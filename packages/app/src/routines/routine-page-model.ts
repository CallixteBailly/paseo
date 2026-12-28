import type {
  RoutineLinkCheck,
  RoutineOutcome,
  RoutineProposal,
} from "@getpaseo/protocol/routines/types";
import type { ScheduleRun } from "@getpaseo/protocol/schedule/types";

/**
 * The page of a routine as the app reads it, pure so a test reads it: the chip of a row, the line
 * of the links (never "all answer" when one is unread), the view of one run (its outcome and the
 * reason of a missed occurrence), and the list of proposals after a decision.
 */

/** The word of each outcome on the app, as a chip reads it. */
export function routineOutcomeKey(outcome: RoutineOutcome): string {
  return `routines.outcome.${outcome}`;
}

/** The tone of a chip per outcome: success, error, or the muted rest. */
export type RoutineChipTone = "success" | "error" | "warning" | "muted";

const ROUTINE_CHIP_TONES: Record<RoutineOutcome, RoutineChipTone> = {
  running: "warning",
  waiting: "warning",
  done: "success",
  unchanged: "success",
  pending: "warning",
  silent: "muted",
  unfinished: "muted",
  failed: "error",
  cancelled: "muted",
  missed: "error",
  skipped: "muted",
};

export function routineOutcomeTone(outcome: RoutineOutcome): RoutineChipTone {
  return ROUTINE_CHIP_TONES[outcome];
}

/**
 * The line of the links: dead, unread, total. The line never says that all answer while one link
 * is unread; it names the unread count instead.
 */
export function routineLinksLine(links: RoutineLinkCheck): {
  key: string;
  dead: number;
  unread: number;
  total: number;
} {
  // The checker asks every link of the page; `unread` counts the ones it could not read, and it
  // never marks them, so the line says the unread count while one stands.
  if (links.total === 0) {
    return { key: "routines.links.none", dead: 0, unread: 0, total: 0 };
  }
  if (links.unread > 0) {
    return {
      key: "routines.links.unread",
      dead: links.dead.length,
      unread: links.unread,
      total: links.total,
    };
  }
  if (links.dead.length > 0) {
    return {
      key: "routines.links.dead",
      dead: links.dead.length,
      unread: links.unread,
      total: links.total,
    };
  }
  return {
    key: "routines.links.allAnswer",
    dead: links.dead.length,
    unread: links.unread,
    total: links.total,
  };
}

/**
 * One run as the app shows it: its outcome (the daemon's own derivation), and the reason when the
 * occurrence was missed (the sentence of the wire's `missed` field).
 */
export function routineRunView(run: ScheduleRun): {
  outcome: RoutineOutcome;
  missedReason: string | null;
  hasPage: boolean;
} {
  const outcome = outcomeOfRun(run);
  return {
    outcome,
    missedReason: outcome === "missed" ? (run.missed ?? null) : null,
    hasPage: run.reportHtml !== null && run.reportHtml !== undefined,
  };
}

/** The daemon's own derivation of a run's outcome, ported whole. */
export function outcomeOfRun(run: ScheduleRun): RoutineOutcome {
  if (run.status === "running") {
    return "running";
  }
  if (run.missed !== null && run.missed !== undefined) {
    return "missed";
  }
  if (run.status === "failed") {
    return "failed";
  }
  switch (run.end) {
    case "done":
      return run.unchanged === true ? "unchanged" : "done";
    case "pending":
      return "pending";
    case "silent":
      return "silent";
    case "unfinished":
      return "unfinished";
    case "cancelled":
      return "cancelled";
    // A run that ended before the routines read it: nothing says it wrote a page.
    default:
      return "silent";
  }
}

/**
 * The proposals after a decision: an updated proposal takes its place in the list, and one the
 * daemon refused (or could not carry out) stays exactly as it stood.
 */
export function routineProposalsAfterDecision(
  proposals: readonly RoutineProposal[],
  updated: RoutineProposal | null,
): readonly RoutineProposal[] {
  if (updated === null) {
    return proposals;
  }
  return proposals.map((proposal) => (proposal.id === updated.id ? updated : proposal));
}

/** True when a proposal offers its decision buttons: a decision is open while it awaits one. */
export function routineProposalDecidable(proposal: RoutineProposal): boolean {
  return proposal.state === "proposed" || proposal.state === "failed";
}

/** The reasons the wire writes today, so an unknown one can fall to the generic key. */
const ROUTINE_REFUSAL_KEYS: ReadonlySet<string> = new Set([
  "unknown_schedule",
  "unknown_run",
  "unknown_proposal",
  "not_pending",
  "wakes_exhausted",
  "build_busy",
  "nothing_to_build",
  "already_decided",
]);

/**
 * Whether the card of Wake now shows for a page in this state. The wake path accepts exactly the
 * runs that ended pending or silent; the daemon never sends a `waiting` page, and a run in any
 * other state has nothing to wake.
 */
export function routineWakeAvailable(state: RoutineOutcome): boolean {
  return state === "pending" || state === "silent";
}

/** The key of a refusal in the app, or the generic key for a reason the app does not know. */
export function routineRefusalKey(refusal: string): string {
  return ROUTINE_REFUSAL_KEYS.has(refusal)
    ? `routines.refused.${refusal}`
    : "routines.refused.generic";
}
