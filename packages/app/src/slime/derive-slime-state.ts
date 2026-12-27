import {
  computeSlimeMood,
  rankSlimeSessions,
  slimeBadge,
  type SlimeSessionInput,
} from "@getpaseo/protocol/slime/slime-state";
import type {
  SlimeCounts,
  SlimeMood,
  SlimeRoutineItem,
  SlimeState,
  SlimeVoiceState,
} from "@getpaseo/protocol/slime/types";
import type { AgentLifecycleStatus } from "@getpaseo/protocol/agent-lifecycle";

/**
 * What the Slime needs of one agent, as the session store holds it. `pendingPermissions` is the
 * count of permission requests the agent waits on, `archived` is true for an archived agent and
 * `lastActivityAt` is the ISO moment of its last change.
 */
export interface SlimeAgentInput {
  id: string;
  status: AgentLifecycleStatus;
  title: string | null;
  lastActivityAt: string;
  pendingPermissions: number;
  archived: boolean;
}

/** What the Slime needs of one scheduled task, as the schedules query holds it. */
export interface SlimeScheduleInput {
  id: string;
  title: string;
  status: "active" | "paused" | "completed";
  nextRunAt: string | null;
  lastRunAt: string | null;
}

export interface DeriveSlimeStateInput {
  agents: readonly SlimeAgentInput[];
  voice: SlimeVoiceState;
  schedules: readonly SlimeScheduleInput[];
  /** False until the replica has loaded; the Slime draws nothing before. */
  ready: boolean;
}

/** The wire state of the Slime plus the badge its counts name, as the widget draws it. */
export type SlimeDerivedState = SlimeState & {
  badge: ReturnType<typeof slimeBadge>;
};

/** A paseo agent as a session the Slime counts. A closed or archived agent counts for nothing. */
export function slimeSessionOfAgent(agent: SlimeAgentInput): SlimeSessionInput {
  return {
    id: agent.id,
    closed: agent.archived || agent.status === "closed",
    status: slimeSessionStatusOf(agent),
    title: agent.title,
    lastActivityAt: agent.lastActivityAt,
  };
}

/** The status of the Slime an agent wears: what waits for the owner first, then what runs, what failed, and the rest. */
export function slimeSessionStatusOf(agent: SlimeAgentInput): SlimeSessionInput["status"] {
  if (agent.pendingPermissions > 0) return "waiting_approval";
  if (agent.status === "running" || agent.status === "initializing") return "running";
  if (agent.status === "error") return "error";
  return "rest";
}

/** The last outcome a schedule names. The run fields of a routine are not in service yet, so a task that ran under an active cadence names nothing. */
function routineOutcomeOf(schedule: SlimeScheduleInput): SlimeRoutineItem["outcome"] {
  if (schedule.lastRunAt === null) return null;
  return schedule.status === "completed" ? "done" : null;
}

function routineItemsOf(schedules: readonly SlimeScheduleInput[]): SlimeRoutineItem[] {
  return schedules.map((schedule) => ({
    scheduleId: schedule.id,
    title: schedule.title,
    outcome: routineOutcomeOf(schedule),
    nextRunAt: schedule.nextRunAt,
  }));
}

function countsOf(sessions: readonly SlimeSessionInput[]): SlimeCounts {
  let approvals = 0;
  let running = 0;
  let open = 0;
  for (const session of sessions) {
    if (session.closed === true) continue;
    if (session.status === "waiting_approval") approvals += 1;
    if (session.status === "running") running += 1;
    if (session.status !== "rest" && session.status !== "done") open += 1;
  }
  return { approvals, running, open };
}

/**
 * The whole state of the Slime, derived on the client (spec R1): the voice wins, then what waits
 * for the owner, then what failed, then what runs; the sessions are ranked; the badge counts what
 * needs its owner. Pure: a test feeds it and reads the state.
 */
export function deriveSlimeState(input: DeriveSlimeStateInput): SlimeDerivedState {
  const sessions = input.agents.map(slimeSessionOfAgent);
  const mood: SlimeMood = computeSlimeMood({ voiceState: input.voice, sessions });
  const counts = countsOf(sessions);
  return {
    mood,
    sessions: rankSlimeSessions(sessions),
    counts,
    badge: slimeBadge(counts),
    routines: routineItemsOf(input.schedules),
    ready: input.ready,
  };
}
