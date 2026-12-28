import { isPathInsideRoot } from "../../utils/path.js";
import type { RoutineOutcome } from "@getpaseo/protocol/routines/types";
import type { ScheduleRun } from "@getpaseo/protocol/schedule/types";
import type {
  ProjectFoundAddress,
  ProjectListItem,
  ProjectLocalServer,
  ProjectRoutineReport,
} from "@getpaseo/protocol/projects/types";
import type { ProjectSettings } from "@getpaseo/protocol/projects/settings-schema";

/**
 * The overview: one line per active project, ranked by the latest activity, with what runs there
 * and where it opens. The caller resolves the records, the agents and the destinations, so a
 * failure in the destinations never reaches the ranking. Pure functions only.
 */

export interface OverviewProject {
  projectId: string;
  rootPath: string;
  displayName: string;
  kind: "git" | "non_git";
  updatedAt: string;
  archivedAt?: string | null;
}

export interface OverviewWorkspace {
  workspaceId: string;
  projectId: string | null;
  archivedAt?: string | null;
}

export interface OverviewAgent {
  id: string;
  provider: string;
  workspaceId?: string;
  title?: string | null;
  lastStatus: string;
  requiresAttention?: boolean;
  attentionReason?: string | null;
  lastActivityAt?: string;
  updatedAt: string;
  archivedAt?: string | null;
  internal?: boolean;
  background?: boolean;
}

export interface OverviewSchedule {
  id: string;
  name: string | null;
  lastRunAt: string | null;
  /** The run that started last, or null for a schedule that never ran. */
  lastRun: ScheduleRun | null;
  target:
    | { type: "agent"; agentId: string }
    | { type: "new-agent"; config: { cwd: string; [key: string]: unknown } };
}

export interface ProjectOverviewInput {
  projects: readonly OverviewProject[];
  workspaces: readonly OverviewWorkspace[];
  agentsOf: (workspaceIds: readonly string[]) => Promise<readonly OverviewAgent[]>;
  /** Where the agent a schedule drives works, or null when it is gone. */
  agentCwd: (agentId: string) => Promise<string | null>;
  schedules: readonly OverviewSchedule[];
  branchOf: (rootPath: string) => Promise<string | null>;
  folderExists: (rootPath: string) => Promise<boolean>;
  settingsOf: (projectId: string) => ProjectSettings;
  serversOf: (projectId: string) => readonly ProjectLocalServer[];
  foundOf: (projectId: string) => readonly ProjectFoundAddress[];
  /** The moment the hour of the failures is counted from, in ISO. */
  now: string;
}

/**
 * The outcome of the last run of a schedule, as its card reads it. A run that is going reads
 * running; a missed occurrence reads missed, never failed; a run that ended reads its end, and
 * `done` reads unchanged when its page did not change. A run that keeps no end (a daemon or a
 * feature that writes none) reads failed when it failed, and without an outcome otherwise.
 */
export function outcomeOfLastRun(schedule: OverviewSchedule): RoutineOutcome | null {
  const run = schedule.lastRun;
  if (run === null) return null;
  if (run.status === "running") return "running";
  // A missed occurrence is kept as a failed run that never started.
  if (run.missed) return "missed";
  const end = run.end ?? null;
  // COMPAT(routineRunFields): a run written before the routine fields, or without them.
  if (end === null) return run.status === "failed" ? "failed" : null;
  if (end === "done") return run.unchanged === true ? "unchanged" : "done";
  return end;
}

/** The run that started last, the later of two that started together; null when there is none. */
export function latestRun(runs: readonly ScheduleRun[]): ScheduleRun | null {
  let latest: ScheduleRun | null = null;
  for (const run of runs) {
    if (latest === null || run.startedAt >= latest.startedAt) {
      latest = run;
    }
  }
  return latest;
}

/** Whether an agent counts as running right now. */
function isRunningAgent(agent: OverviewAgent): boolean {
  return agent.lastStatus === "initializing" || agent.lastStatus === "running";
}

/** Whether an agent waits for the owner at a permission. */
function isWaitingAgent(agent: OverviewAgent): boolean {
  return agent.requiresAttention === true && agent.attentionReason === "permission";
}

/** Whether an agent failed within the hour that ended at `nowMs`. A timestamp from the future is never one. */
function isRecentFailure(agent: OverviewAgent, nowMs: number): boolean {
  if (agent.lastStatus !== "error") return false;
  const at = agent.lastActivityAt ?? agent.updatedAt;
  if (at === undefined) return false;
  const age = nowMs - new Date(at).getTime();
  return age >= 0 && age <= 3_600_000;
}

/** The latest activity over the agents, or the fallback when none of them ever ran. */
function latestOf(agents: readonly OverviewAgent[], fallback: string): string {
  let latest = fallback;
  for (const agent of agents) {
    const at = agent.lastActivityAt ?? agent.updatedAt;
    if (at.localeCompare(latest) > 0) latest = at;
  }
  return latest;
}

/** Maps `fn` over `items`, four at a time. */
async function mapBounded<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const answers: R[] = items.map(() => undefined as never);
  let next = 0;
  const workers = Array.from({ length: Math.min(4, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      answers[index] = await fn(items[index]!);
    }
  });
  await Promise.all(workers);
  return answers;
}

/** The schedules that work in the folder of the project or below it. */
async function reportsOf(
  input: ProjectOverviewInput,
  project: OverviewProject,
): Promise<ProjectRoutineReport[]> {
  const reports: ProjectRoutineReport[] = [];
  for (const schedule of input.schedules) {
    const cwd =
      schedule.target.type === "new-agent"
        ? schedule.target.config.cwd
        : await input.agentCwd(schedule.target.agentId);
    if (!cwd || !isPathInsideRoot(project.rootPath, cwd)) continue;
    reports.push({
      scheduleId: schedule.id,
      title: schedule.name ?? schedule.id,
      lastRunAt: schedule.lastRunAt,
      outcome: outcomeOfLastRun(schedule),
    });
  }
  return reports;
}

/**
 * One line per active project, ranked by the latest activity of its agents, the project's own last
 * change otherwise. An archived agent, an internal one and a background one never answer it.
 */
export async function buildOverview(input: ProjectOverviewInput): Promise<ProjectListItem[]> {
  const nowMs = new Date(input.now).getTime();
  // An archived project is absent from the answer.
  const live = input.projects.filter((project) => !project.archivedAt);
  // The branch and the folder reads cost a stat or a git call per project: four at a time.
  const branches = await mapBounded(live, (project) => input.branchOf(project.rootPath));
  const folders = await mapBounded(live, (project) => input.folderExists(project.rootPath));
  const items: ProjectListItem[] = [];
  for (const [index, project] of live.entries()) {
    const workspaces = input.workspaces.filter(
      (workspace) => !workspace.archivedAt && workspace.projectId === project.projectId,
    );
    const agents = await input.agentsOf(workspaces.map((workspace) => workspace.workspaceId));
    const own = agents.filter((agent) => !agent.internal && !agent.background);
    items.push({
      projectId: project.projectId,
      rootPath: project.rootPath,
      displayName: project.displayName,
      kind: project.kind,
      branch: branches[index] ?? null,
      folderExists: folders[index] ?? false,
      workspaceCount: workspaces.length,
      agentCount: own.length,
      runningCount: own.filter(isRunningAgent).length,
      waitingCount: own.filter(isWaitingAgent).length,
      failedCount: own.filter((agent) => isRecentFailure(agent, nowMs)).length,
      lastActivityAt: latestOf(own, project.updatedAt),
      links: input.settingsOf(project.projectId).links,
      found: [...input.foundOf(project.projectId)],
      servers: [...input.serversOf(project.projectId)],
      routineReports: await reportsOf(input, project),
    });
  }
  items.sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt));
  return items;
}
