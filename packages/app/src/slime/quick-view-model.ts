import type { SlimeRoutineItem, SlimeSessionStatus } from "@getpaseo/protocol/slime/types";
import { slimeSessionStatusOf, type SlimeAgentInput } from "./derive-slime-state";

/**
 * The two groups of the quick view, pure so a test reads them: the conversations that need
 * attention (a permission first, then a run, then a turn that waits for its owner, then a failure
 * of the last hour, three at most) and the automatic tasks (title, next run, last outcome).
 */

/** How many conversations the quick view lists. */
export const SLIME_QUICK_VIEW_CONVERSATIONS_MAX = 3;
/** How many tasks the quick view lists. */
export const SLIME_QUICK_VIEW_TASKS_MAX = 5;
/** How long a failure stays listed, in milliseconds. */
export const SLIME_FAILURE_WINDOW_MS = 3_600_000;

/** One conversation of the quick view, in the order the groups read. */
export interface SlimeConversationRow {
  serverId: string;
  agentId: string;
  title: string | null;
  status: SlimeSessionStatus;
  /** Which group the row stands in, in display order. */
  group: "permission" | "running" | "waiting" | "failed";
}

/** One automatic task of the quick view. */
export interface SlimeTaskRow {
  scheduleId: string;
  title: string;
  nextRunAt: string | null;
  outcome: SlimeRoutineItem["outcome"];
}

const GROUP_ORDER: Record<SlimeConversationRow["group"], number> = {
  permission: 0,
  running: 1,
  waiting: 2,
  failed: 3,
};

function groupOf(agent: SlimeAgentInput, nowMs: number): SlimeConversationRow["group"] | null {
  if (agent.pendingPermissions > 0) return "permission";
  if (agent.status === "running") return "running";
  if (agent.status === "error") {
    const failedAt = Date.parse(agent.lastActivityAt);
    if (Number.isNaN(failedAt) || nowMs - failedAt <= SLIME_FAILURE_WINDOW_MS) return "failed";
    return null;
  }
  if (agent.status === "idle") return "waiting";
  return null;
}

/**
 * The conversations of the quick view, the urgent first: a permission, then a run, then a turn
 * that waits for its owner, then a failure of the last hour; within a group the latest first.
 */
export function quickViewConversations(
  agents: readonly (SlimeAgentInput & { serverId: string })[],
  now: string,
): SlimeConversationRow[] {
  const nowMs = Date.parse(now);
  const rows: (SlimeConversationRow & { lastActivityAt: string })[] = [];
  for (const agent of agents) {
    if (agent.archived || agent.status === "closed") continue;
    const group = groupOf(agent, nowMs);
    if (group === null) continue;
    rows.push({
      serverId: agent.serverId,
      agentId: agent.id,
      title: agent.title,
      status: slimeSessionStatusOf(agent),
      group,
      lastActivityAt: agent.lastActivityAt,
    });
  }
  rows.sort(
    (left, right) =>
      GROUP_ORDER[left.group] - GROUP_ORDER[right.group] ||
      Date.parse(right.lastActivityAt) - Date.parse(left.lastActivityAt) ||
      left.agentId.localeCompare(right.agentId),
  );
  return rows.slice(0, SLIME_QUICK_VIEW_CONVERSATIONS_MAX).map((row) => ({
    serverId: row.serverId,
    agentId: row.agentId,
    title: row.title,
    status: row.status,
    group: row.group,
  }));
}

/** How many conversations the groups hold in all, before the cap of three: the number the header shows. */
export function quickViewConversationCount(
  agents: readonly (SlimeAgentInput & { serverId: string })[],
  now: string,
): number {
  const nowMs = Date.parse(now);
  let count = 0;
  for (const agent of agents) {
    if (agent.archived || agent.status === "closed") continue;
    if (groupOf(agent, nowMs) !== null) count += 1;
  }
  return count;
}

/** The tasks of the quick view: what has a next run first, soonest first, then what never runs again. */
export function quickViewTasks(routines: readonly SlimeRoutineItem[]): SlimeTaskRow[] {
  const rows = routines.map((routine) => ({
    scheduleId: routine.scheduleId,
    title: routine.title,
    nextRunAt: routine.nextRunAt,
    outcome: routine.outcome,
  }));
  rows.sort((left, right) => {
    if (left.nextRunAt !== null && right.nextRunAt !== null) {
      return (
        Date.parse(left.nextRunAt) - Date.parse(right.nextRunAt) ||
        left.title.localeCompare(right.title)
      );
    }
    if (left.nextRunAt !== null) return -1;
    if (right.nextRunAt !== null) return 1;
    return left.title.localeCompare(right.title);
  });
  return rows.slice(0, SLIME_QUICK_VIEW_TASKS_MAX);
}
