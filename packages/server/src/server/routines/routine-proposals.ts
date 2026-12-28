import { randomUUID } from "node:crypto";
import type { RoutineProposal, RoutineProposalPatch } from "@getpaseo/protocol/routines/types";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";
import type { ScheduleRun, StoredSchedule } from "@getpaseo/protocol/schedule/types";
import { parseClosingBlocks } from "./routine-rules.js";

/**
 * The improvements a routine proposes: what the agent wrote in its closing proposals block, and
 * what the daemon itself reads from the last three runs of the task. Each proposal is said once
 * per task, kept by its title folded to lower case without its accents, and nothing is applied
 * before the person decides it.
 */

/** How many runs of a task a rule of the daemon reads before it speaks. */
export const DAEMON_RULE_RUNS = 3;

/** A title as it is compared with another: lower case, without its accents, folded marks. */
export function foldRoutineTitle(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** The proposals an agent wrote in its closing block, as the daemon keeps them. */
export function proposalsFromAnswer(
  answer: string,
  scheduleId: string,
  runId: string | null,
  now: Date,
): RoutineProposal[] {
  const { proposals } = parseClosingBlocks(answer);
  const kept: RoutineProposal[] = [];
  for (const draft of proposals) {
    if (kept.length >= ROUTINE_LIMITS.proposalsPerAnswer) {
      break;
    }
    if (!draft.title || (draft.order === null && draft.patch === null)) {
      continue;
    }
    kept.push({
      id: randomUUID(),
      scheduleId,
      runId,
      source: "agent",
      title: draft.title,
      why: draft.why,
      order: draft.order,
      patch: draft.patch,
      // The wire carries the criteria as one text, the lines kept apart.
      acceptance: draft.acceptance.length > 0 ? draft.acceptance.join("\n") : null,
      verifyCommand: draft.verifyCommand,
      state: "proposed",
      buildAgentId: null,
      createdAt: now.toISOString(),
      decidedAt: null,
    });
  }
  return kept;
}

function endsOfLastRuns(runs: ScheduleRun[]): (string | null)[] {
  // Only the runs that were attempted count: a missed occurrence has an outside cause and is
  // no failure of the task, and it does not break a streak either.
  return [...runs]
    .filter((run) => run.status !== "running" && run.missed == null)
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
    .slice(-DAEMON_RULE_RUNS)
    .map((run) => run.end ?? null);
}

function baseProposal(input: {
  scheduleId: string;
  title: string;
  why: string;
  order: string | null;
  patch: RoutineProposalPatch | null;
  acceptance: string | null;
  now: Date;
}): RoutineProposal {
  return {
    id: randomUUID(),
    scheduleId: input.scheduleId,
    runId: null,
    source: "daemon",
    title: input.title,
    why: input.why,
    order: input.order,
    patch: input.patch,
    acceptance: input.acceptance,
    verifyCommand: null,
    state: "proposed",
    buildAgentId: null,
    createdAt: input.now.toISOString(),
    decidedAt: null,
  };
}

/**
 * What the daemon itself proposes for a task, read from its last three runs alone: three
 * identical pages propose a prompt that skips the work when nothing changed; three runs that
 * ended silent or unfinished propose to make the task write its page; three failures propose to
 * fix them. A missed occurrence is never a failure of the task: it has an outside cause.
 */
export function daemonRuleProposals(
  schedule: StoredSchedule,
  existing: readonly RoutineProposal[],
  now: Date,
): RoutineProposal[] {
  const ends = endsOfLastRuns(schedule.runs);
  if (ends.length < DAEMON_RULE_RUNS) {
    return [];
  }
  const taken = new Set(existing.map((proposal) => foldRoutineTitle(proposal.title)));
  const drafts: RoutineProposal[] = [];

  if (ends.every((end) => end === "done")) {
    const reports = [...schedule.runs]
      .filter((run) => run.end === "done")
      .sort((left, right) => left.startedAt.localeCompare(right.startedAt))
      .slice(-DAEMON_RULE_RUNS)
      .map((run) => run.reportHtml ?? "");
    const identical =
      reports.every((report) => report !== "") &&
      reports.slice(1).every((report) => report === reports[0]);
    const title = "Run only when the result changes";
    if (identical && !taken.has(foldRoutineTitle(title))) {
      drafts.push(
        baseProposal({
          scheduleId: schedule.id,
          title,
          why: "The last three pages are identical: the task runs for a result that does not change.",
          order: null,
          patch: {
            name: null,
            prompt: `${schedule.prompt}\n\nIf nothing has changed since the previous run, do not do the work again: check quickly, write a short report page that says so, and close with a recap that says nothing changed.`,
          },
          acceptance: null,
          now,
        }),
      );
    }
  }

  const title = "Make this task write its page";
  if (
    !taken.has(foldRoutineTitle(title)) &&
    ends.every((end) => end === "silent" || end === "unfinished")
  ) {
    drafts.push(
      baseProposal({
        scheduleId: schedule.id,
        title,
        why: "The last three runs ended without a report page.",
        order:
          "Find why the runs of this scheduled task return no report page (work left in the background, an order that never ends) and fix what allows it, in this folder. In the end, a run of the task writes its report page and its recap.",
        patch: null,
        acceptance: "A run of the task writes its report page\nThe recap of the run is returned",
        now,
      }),
    );
  }

  const title2 = "Fix the failures of this task";
  if (!taken.has(foldRoutineTitle(title2)) && ends.every((end) => end === "failed")) {
    drafts.push(
      baseProposal({
        scheduleId: schedule.id,
        title: title2,
        why: "The last three runs failed, with no known outside cause.",
        order:
          "Read how the last three runs of this scheduled task ended (what failed, and why), find the cause in this folder and fix what allows it. In the end, a run of the task ends without a failure.",
        patch: null,
        acceptance:
          "A run of the task ends without a failure\nThe cause of the failure is fixed in this folder",
        now,
      }),
    );
  }
  return drafts;
}

/** Merges incoming proposals into the kept ones: a title already kept is never proposed twice. */
export function mergeProposals(
  existing: readonly RoutineProposal[],
  incoming: readonly RoutineProposal[],
): RoutineProposal[] {
  const kept = [...existing];
  const taken = new Set(existing.map((proposal) => foldRoutineTitle(proposal.title)));
  for (const proposal of incoming) {
    if (!taken.has(foldRoutineTitle(proposal.title))) {
      taken.add(foldRoutineTitle(proposal.title));
      kept.push(proposal);
    }
  }
  return kept;
}

/** Newest first, the ones that wait first among equals. */
export function sortProposals(proposals: readonly RoutineProposal[]): RoutineProposal[] {
  return [...proposals].sort((left, right) => {
    if (left.state !== right.state) {
      return stateRank(left.state) - stateRank(right.state);
    }
    return right.createdAt.localeCompare(left.createdAt);
  });
}

function stateRank(state: RoutineProposal["state"]): number {
  switch (state) {
    case "proposed":
      return 0;
    case "accepted":
    case "building":
      return 1;
    case "built":
    case "failed":
      return 2;
    case "refused":
      return 3;
  }
}
