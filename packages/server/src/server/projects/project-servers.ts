import { isPathInsideRoot } from "../../utils/path.js";
import type { ProjectLocalServer } from "@getpaseo/protocol/projects/types";

/**
 * The servers that listen on this machine, and the project each one works in. `lsof` is asked in
 * two steps: the listeners first, then the working folders of the listening processes only. The
 * runner is injected, bounded, and always called with an argument array. Pure parsing besides.
 */

/** How long an lsof read may take, at the most. */
export const LSOF_BOUND_MS = 5000;

/** Characters of the process name the card shows, at the most. */
export const PROCESS_NAME_MAX = 22;

/** A process whose name holds this marker belongs to a host application, not to a project. */
const HELPER_MARKER = " Helper";

export interface LsofProcess {
  pid: number;
  command: string;
  /** The working folder of the process, when the read carried it. */
  cwd: string | null;
  /** The parent of the process, when the read carried it. */
  parentPid: number | null;
  /** The sockets or paths the process holds, as `lsof` names them. */
  names: string[];
}

export interface ProjectServersInput {
  /** The active projects, read when the listeners are grouped. */
  projectsOf: () => Promise<readonly { projectId: string; rootPath: string }[]>;
  /** Runs a command with an argument array within the bound; rejects when it cannot. */
  run: (file: string, args: string[], boundMs: number) => Promise<{ stdout: string }>;
  /** The parent of each process, as `ps -axo pid=,ppid=` reads. */
  parents: () => Promise<ReadonlyMap<number, number>>;
  /** The pid of the daemon: a listener in its family was started by paseo. */
  daemonPid: number;
  /** The real path of a folder, or null when it is gone: membership compares real paths. */
  realpathOf: (path: string) => Promise<string | null>;
}

/** What one lsof read of the listeners is asked for. */
export const LISTENERS_ARGS = ["-Fpcfn", "-nP", "-iTCP", "-sTCP:LISTEN"] as const;

/** What one lsof read of the working folders is asked for. */
export function processArgs(pids: readonly number[]): string[] {
  return ["-Fpcfn", "-nP", "-p", pids.join(",")];
}

/** The parent of each process, from `ps -axo pid=,ppid=`. */
export function parseParents(stdout: string): Map<number, number> {
  const parents = new Map<number, number>();
  for (const line of stdout.split("\n")) {
    const pair = line.trim().split(/\s+/);
    const child = Number(pair[0]);
    const parent = Number(pair[1]);
    if (!Number.isInteger(child) || !Number.isInteger(parent)) continue;
    parents.set(child, parent);
  }
  return parents;
}

/** Reads `lsof -Fpcfn`: a `p` record opens a process; an `n` record names what it holds. */
export function parseLsofProcesses(stdout: string): LsofProcess[] {
  const processes: LsofProcess[] = [];
  let current: LsofProcess | null = null;
  let nextNameIsCwd = false;
  for (const line of stdout.split("\n")) {
    if (line.length < 2) continue;
    const field = line[0]!;
    const value = line.slice(1);
    if (field === "p") {
      const pid = Number(value);
      if (!Number.isInteger(pid)) continue;
      current = { pid, command: "", cwd: null, parentPid: null, names: [] };
      processes.push(current);
      nextNameIsCwd = false;
    } else if (!current) {
      continue;
    } else if (field === "c") {
      current.command = value;
    } else if (field === "R") {
      const parent = Number(value);
      if (Number.isInteger(parent)) current.parentPid = parent;
    } else if (field === "f") {
      nextNameIsCwd = value === "cwd";
    } else if (field === "n") {
      if (nextNameIsCwd) current.cwd = value;
      else current.names.push(value);
      nextNameIsCwd = false;
    }
  }
  return processes;
}

/** The port of a socket name (`*:3000`, `127.0.0.1:5173`, `[::]:5173`), or null. */
function portOf(name: string): number | null {
  const at = name.lastIndexOf(":");
  if (at < 0) return null;
  const port = Number(name.slice(at + 1));
  return Number.isInteger(port) && port > 0 ? port : null;
}

/** The host of a socket name as the card reads it: a wildcard reads as localhost. */
function hostOf(name: string): string {
  const withoutPort = name.slice(0, name.lastIndexOf(":"));
  if (["*", "0.0.0.0", "[::]", "::"].includes(withoutPort)) return "localhost";
  if (withoutPort.startsWith("[") && withoutPort.endsWith("]")) return withoutPort.slice(1, -1);
  return withoutPort;
}

/**
 * The listeners of the machine, grouped by the project the working folder of their process belongs
 * to, and the sentence that says what was left out. A machine without lsof, or one whose read
 * fails, answers no server: a project without servers is a valid answer.
 */
export async function listListeningServers(
  input: ProjectServersInput,
): Promise<{ servers: Record<string, ProjectLocalServer[]>; helpersNote: string | null }> {
  let listeners: LsofProcess[];
  let projects: readonly { projectId: string; rootPath: string }[];
  try {
    listeners = parseLsofProcesses(
      (await input.run("lsof", [...LISTENERS_ARGS], LSOF_BOUND_MS)).stdout,
    );
    // `ps` and the grouping are asked only when something listens: an idle machine costs one read.
    projects = listeners.length > 0 ? await input.projectsOf() : [];
  } catch {
    return { servers: {}, helpersNote: null };
  }
  const helpers = listeners.filter((process) => process.command.includes(HELPER_MARKER));
  const listening = listeners.filter((process) => !process.command.includes(HELPER_MARKER));
  const folders = new Map<number, string>();
  const listeningPids = listening.map((process) => process.pid);
  if (listeningPids.length > 0) {
    try {
      for (const process of parseLsofProcesses(
        (await input.run("lsof", processArgs(listeningPids), LSOF_BOUND_MS)).stdout,
      )) {
        if (process.cwd) folders.set(process.pid, process.cwd);
      }
    } catch {
      // The folders could not be read: the listeners stay without a project.
    }
  }
  let parents: ReadonlyMap<number, number> = new Map();
  try {
    parents = await input.parents();
  } catch {
    // Without the parents, no server is known to be started by paseo.
  }
  // Started by paseo: the parent walk from the process reaches the daemon, eight steps at the
  // most. A server an agent started is said not to be paseo's.
  const inFamily = (pid: number): boolean => {
    let current: number | undefined = pid;
    for (let steps = 0; steps < 8 && current !== undefined; steps++) {
      if (current === input.daemonPid) return true;
      current = parents.get(current);
    }
    return false;
  };
  const realRoots = new Map<string, string | null>();
  for (const project of projects) {
    realRoots.set(project.projectId, await input.realpathOf(project.rootPath));
  }
  const grouped: Record<string, ProjectLocalServer[]> = {};
  for (const process of listening) {
    process.parentPid = parents.get(process.pid) ?? null;
    const cwd = folders.get(process.pid);
    if (!cwd) continue;
    const realCwd = await input.realpathOf(cwd);
    if (!realCwd) continue;
    const owner = projects.find((project) => {
      const realRoot = realRoots.get(project.projectId);
      return (
        realRoot !== null &&
        realRoot !== undefined &&
        (realCwd === realRoot || isPathInsideRoot(realRoot, realCwd))
      );
    });
    if (!owner) continue;
    const name = process.names[0] ?? "";
    const port = portOf(name);
    if (port === null) continue;
    const entry: ProjectLocalServer = {
      port,
      address: `${hostOf(name)}:${port}`,
      process: process.command.slice(0, PROCESS_NAME_MAX),
      startedByPaseo: inFamily(process.pid),
    };
    grouped[owner.projectId] = [...(grouped[owner.projectId] ?? []), entry];
  }
  let helpersNote: string | null = null;
  if (helpers.length === 1) {
    helpersNote = "1 helper process of a host application listens and is left out.";
  } else if (helpers.length > 1) {
    helpersNote = `${helpers.length} helper processes of a host application listen and are left out.`;
  }
  return { servers: grouped, helpersNote };
}
