import type { ProjectJournal, ProjectJournalEntry } from "@getpaseo/protocol/projects/types";

/**
 * The journal of a project: what runs, what waits for the owner, and what ended, across its
 * workspaces. Pure: the caller resolves the agents and the names of their workspaces.
 */

/** Entries the done list holds, at the most; the rest is counted in `moreDone`. */
export const PROJECT_JOURNAL_DONE_MAX = 15;

/** A record the journal reads, with only the fields it needs. */
export interface JournalAgent {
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
}

export interface ProjectJournalInput {
  projectId: string;
  /** The agents of the workspaces of the project, archived ones left out by the caller. */
  agents: readonly JournalAgent[];
  /** The name of each workspace, by id. */
  workspaceNames: ReadonlyMap<string, string>;
  now: string;
}

function byLatestActivity(left: ProjectJournalEntry, right: ProjectJournalEntry): number {
  return (right.lastActivityAt ?? "").localeCompare(left.lastActivityAt ?? "");
}

/** One row of the journal, as the wire carries it. */
function entryOf(
  agent: JournalAgent,
  status: ProjectJournalEntry["status"],
  workspaceNames: ReadonlyMap<string, string>,
  now: string,
): ProjectJournalEntry {
  return {
    agentId: agent.id,
    title: agent.title ?? null,
    provider: agent.provider,
    status,
    workspaceId: agent.workspaceId ?? null,
    workspaceName: agent.workspaceId ? (workspaceNames.get(agent.workspaceId) ?? null) : null,
    lastActivityAt: agent.lastActivityAt ?? agent.updatedAt ?? now,
  };
}

/**
 * The journal in three lists, the latest activity first in each: what runs, what waits for a
 * permission, and what ended (at rest and begun). The done list holds fifteen at the most, and
 * `moreDone` says when the rest exists.
 */
export function buildJournal(input: ProjectJournalInput): ProjectJournal {
  const running: ProjectJournalEntry[] = [];
  const waiting: ProjectJournalEntry[] = [];
  const done: ProjectJournalEntry[] = [];
  for (const agent of input.agents) {
    if (agent.requiresAttention && agent.attentionReason === "permission") {
      waiting.push(entryOf(agent, "waiting_approval", input.workspaceNames, input.now));
    } else if (agent.lastStatus === "initializing" || agent.lastStatus === "running") {
      running.push(entryOf(agent, "running", input.workspaceNames, input.now));
    } else if (agent.lastStatus === "error") {
      done.push(entryOf(agent, "error", input.workspaceNames, input.now));
    } else if (agent.lastActivityAt) {
      done.push(entryOf(agent, "done", input.workspaceNames, input.now));
    } else {
      done.push(entryOf(agent, "rest", input.workspaceNames, input.now));
    }
  }
  running.sort(byLatestActivity);
  waiting.sort(byLatestActivity);
  done.sort(byLatestActivity);
  return {
    projectId: input.projectId,
    running,
    waiting,
    done: done.slice(0, PROJECT_JOURNAL_DONE_MAX),
    moreDone: done.length > PROJECT_JOURNAL_DONE_MAX,
  };
}

/** The journal status of an agent, as the journal and the inspection read it. */
export function statusOfAgent(agent: JournalAgent): ProjectJournalEntry["status"] {
  if (agent.requiresAttention && agent.attentionReason === "permission") return "waiting_approval";
  if (agent.lastStatus === "initializing" || agent.lastStatus === "running") return "running";
  if (agent.lastStatus === "error") return "error";
  if (agent.lastActivityAt) return "done";
  return "rest";
}

/** One row of the journal, as the wire carries it, for the inspection. */
export function journalEntryOf(
  agent: JournalAgent,
  status: ProjectJournalEntry["status"],
  workspaceNames: ReadonlyMap<string, string>,
  now: string,
): ProjectJournalEntry {
  return entryOf(agent, status, workspaceNames, now);
}
