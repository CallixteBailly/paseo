import { describe, expect, it } from "vitest";
import {
  LSOF_BOUND_MS,
  listListeningServers,
  parseLsofProcesses,
  parseParents,
  processArgs,
  type ProjectServersInput,
} from "./project-servers.js";

const ROOT = "/Users/me/projects/app";
const WORKTREE = `${ROOT}/.paseo/worktrees/feature`;

/** `lsof -Fpcfn` output: two listeners, one helper of a host application, and the working folders. */
const LISTENERS_OUTPUT = [
  "p4101",
  "cnode",
  "f28u",
  "tIPv4",
  "n*:3000",
  "p4102",
  "cvite",
  "f22u",
  "tIPv4",
  "n127.0.0.1:5173",
  "p4200",
  "cCode Helper",
  "f19u",
  "tIPv4",
  "nlocalhost:9229",
].join("\n");

const FOLDERS_OUTPUT = [
  "p4101",
  "cnode",
  "fcwd",
  `n${WORKTREE}`,
  "p4102",
  "cvite",
  "fcwd",
  `n${ROOT}/apps/web`,
].join("\n");

function input(over: Partial<ProjectServersInput> = {}): ProjectServersInput {
  const calls: Array<{ file: string; args: string[]; boundMs: number }> = [];
  return {
    projectsOf: async () => [{ projectId: "p1", rootPath: ROOT }],
    run: async (file, args, boundMs) => {
      calls.push({ file, args, boundMs });
      const asked = args.join(" ");
      if (asked.includes("LISTEN")) return { stdout: LISTENERS_OUTPUT };
      if (asked.includes("-p")) return { stdout: FOLDERS_OUTPUT };
      throw new Error(`Unexpected lsof call: ${asked}`);
    },
    parents: async () => parseParents("4101 4242\n"),
    daemonPid: 4242,
    realpathOf: async (path) => path,
    ...over,
  } as ProjectServersInput;
}

describe("parseLsofProcesses", () => {
  it("reads the pid, the command, the parent and the names", () => {
    const processes = parseLsofProcesses(LISTENERS_OUTPUT);
    expect(processes).toHaveLength(3);
    expect(processes[0]).toMatchObject({
      pid: 4101,
      command: "node",
      cwd: null,
      names: ["*:3000"],
    });
    expect(processes[2]).toMatchObject({ pid: 4200, command: "Code Helper" });
  });

  it("reads the working folder where the read carried it", () => {
    const processes = parseLsofProcesses(FOLDERS_OUTPUT);
    expect(processes[0]?.cwd).toBe(WORKTREE);
    expect(processes[0]?.names).toEqual([]);
  });

  it("reads the parents from ps", () => {
    const parents = parseParents(" 4101 4242\n4102 1\n");
    expect(parents.get(4101)).toBe(4242);
    expect(parents.get(4102)).toBe(1);
  });
});

describe("listListeningServers", () => {
  it("reads a listener, its port and its process", async () => {
    const answer = await listListeningServers(input());
    const servers = answer.servers["p1"] ?? [];
    expect(servers).toHaveLength(2);
    expect(servers[0]).toMatchObject({
      port: 3000,
      address: "localhost:3000",
      process: "node",
      startedByPaseo: true,
    });
    // Started by paseo walks the parents up to the daemon, eight steps at the most: a grandchild
    // of the daemon through its own child is still paseo's, a stranger's child is not.
    const grandchild = await listListeningServers(
      input({ parents: async () => parseParents("4101 5000\n5000 4242\n") }),
    );
    expect(grandchild.servers["p1"]?.[0]?.startedByPaseo).toBe(true);
    const stranger = await listListeningServers(
      input({ parents: async () => parseParents("4101 5000\n5000 9999\n") }),
    );
    expect(stranger.servers["p1"]?.[0]?.startedByPaseo).toBe(false);
    expect(servers[1]).toMatchObject({
      port: 5173,
      address: "127.0.0.1:5173",
      process: "vite",
      startedByPaseo: false,
    });
    expect(answer.helpersNote).toBe(
      "1 helper process of a host application listens and is left out.",
    );
  });

  it("a server belongs to the project its process works in, by real paths", async () => {
    // The real path of the working folder differs from its spelling: a symlinked home resolves.
    const answer = await listListeningServers(
      input({
        realpathOf: async (path) =>
          path.startsWith("/Users/me") ? "/Volumes/home" + path.slice("/Users/me".length) : path,
      }),
    );
    expect((answer.servers["p1"] ?? []).map((server) => server.port)).toEqual([3000, 5173]);
    // A folder that resolves outside the root never reads as inside.
    const outside = await listListeningServers(
      input({ realpathOf: async (path) => (path === ROOT ? null : path) }),
    );
    expect(outside.servers).toEqual({});
  });

  it("the helpers of a host application are left out and said", async () => {
    const answer = await listListeningServers(input());
    expect(JSON.stringify(answer.servers)).not.toContain("9229");
    expect(answer.helpersNote).toContain("helper");
    const twoHelpers = [
      LISTENERS_OUTPUT,
      "p4201",
      "cCode Helper",
      "f19u",
      "tIPv4",
      "nlocalhost:9230",
    ].join("\n");
    const many = await listListeningServers(input({ run: async () => ({ stdout: twoHelpers }) }));
    expect(many.helpersNote).toContain("2 helper processes");
  });

  it("nothing listens is empty, never an error", async () => {
    // lsof answers nothing: no server anywhere.
    const quiet = await listListeningServers(input({ run: async () => ({ stdout: "" }) }));
    expect(quiet).toEqual({ servers: {}, helpersNote: null });
    // The machine has no lsof: the same valid answer.
    const withoutLsof = await listListeningServers(
      input({
        run: async () => {
          throw Object.assign(new Error("spawn lsof ENOENT"), { code: "ENOENT" });
        },
      }),
    );
    expect(withoutLsof).toEqual({ servers: {}, helpersNote: null });
  });

  it("runs lsof with an argument array within the bound", async () => {
    const calls: Array<{ file: string; args: string[]; boundMs: number }> = [];
    await listListeningServers(
      input({
        run: async (file, args, boundMs) => {
          calls.push({ file, args, boundMs });
          if (args.includes("-sTCP:LISTEN")) return { stdout: LISTENERS_OUTPUT };
          if (args.includes("-p")) return { stdout: FOLDERS_OUTPUT };
          throw new Error("unexpected");
        },
      }),
    );
    expect(calls.every((call) => call.file === "lsof" && Array.isArray(call.args))).toBe(true);
    expect(calls.every((call) => call.boundMs === LSOF_BOUND_MS)).toBe(true);
    const folders = calls.find((call) => call.args.includes("-p"));
    expect(processArgs([4101, 4102])).toEqual(["-Fpcfn", "-nP", "-p", "4101,4102"]);
    expect(folders?.args[3]).toBe("4101,4102");
  });
});
