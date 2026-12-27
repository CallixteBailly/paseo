import type { RoutineRunEnd } from "@getpaseo/protocol/routines/types";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";

/**
 * What a routine answer closes with, and how a run reads once its turn is over. Ported from
 * ThinnyTT's report and routine rules: the agent closes with fenced blocks, the daemon reads the
 * last block of each kind, and the run carries how it ended.
 */

/** Work an agent left running when it ended its turn. */
export interface RoutinePendingWork {
  /** The minutes it asked the daemon to wait before waking the routine. */
  minutes: number;
  /** What it said about that work, as it wrote it. */
  note: string;
}

/** What a change a proposal applies to the task carries, as the wire patch schema reads it. */
export interface RoutineProposalPatchInput {
  name: string | null;
  prompt: string | null;
}

/** A proposal as an agent writes it, before the daemon keeps it. */
export interface RoutineProposalInput {
  title: string;
  why: string;
  order: string | null;
  patch: RoutineProposalPatchInput | null;
  acceptance: string[];
  verifyCommand: string | null;
}

/** The closing blocks of one answer, the last of each kind read. */
export interface ParsedClosingBlocks {
  /** The raw HTML of the report block. Sanitised later; kept raw here. */
  reportHtml: string | null;
  recap: string | null;
  pending: RoutinePendingWork | null;
  proposals: RoutineProposalInput[];
}

/** The fence that opens a closing block: three backticks or more, its language alone on the line. */
const OPENING_FENCE = /^[ \t]{0,3}`{3,}[ \t]*(report|recap|pending|proposals)[ \t]*$/i;
/** The fence that closes a block: backticks alone on their line. */
const CLOSING_FENCE = /^[ \t]{0,3}`{3,}[ \t]*$/;
/** A number of minutes or hours that opens a pending block: "45 the build runs", "2 hours of build". */
const LEADING_WAIT = /^[ \t]*(\d+)[ \t]*(hours?|heures?|h\b|minutes?|min\b)?[ \t]*[:.,]?[ \t]*/i;

/** The kinds of block an answer may close with. */
type BlockKind = "report" | "recap" | "pending" | "proposals";

/**
 * The work an agent left running, read from its pending block: the first number of the block is
 * the wait, in minutes or in hours, bounded to what ROUTINE_LIMITS allows; the note is the rest.
 */
function parsePendingBlock(text: string): RoutinePendingWork | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  const opening = trimmed.match(LEADING_WAIT);
  let minutes = opening ? Number(opening[1]) : Number.NaN;
  if (opening && /^h/i.test(opening[2] ?? "")) {
    minutes *= 60;
  }
  if (!Number.isFinite(minutes) || minutes < ROUTINE_LIMITS.wakeMinMinutes) {
    minutes = ROUTINE_LIMITS.blindWakeMinutes;
  }
  if (minutes > ROUTINE_LIMITS.pendingMaxMinutes) {
    minutes = ROUTINE_LIMITS.pendingMaxMinutes;
  }
  const note = (opening ? trimmed.slice(opening[0].length) : trimmed).trim();
  return { minutes, note };
}

function textOf(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max).trim() : "";
}

function stringList(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const items: string[] = [];
  for (const item of value) {
    const text = textOf(item, maxChars);
    if (text) {
      items.push(text);
    }
    if (items.length >= maxItems) {
      break;
    }
  }
  return items;
}

function patchOf(value: unknown): RoutineProposalPatchInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.slice(0, 300).trim() || null : null;
  const prompt =
    typeof record.prompt === "string" ? record.prompt.slice(0, 4000).trim() || null : null;
  if (name === null && prompt === null) {
    return null;
  }
  return { name, prompt };
}

function proposalsOf(text: string): RoutineProposalInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const proposals: RoutineProposalInput[] = [];
  for (const item of parsed) {
    if (proposals.length >= ROUTINE_LIMITS.proposalsPerAnswer) {
      break;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const title = textOf(record.title, 300);
    if (!title) {
      continue;
    }
    const patch = patchOf(record.patch);
    const order = textOf(record.order, ROUTINE_LIMITS.answerChars);
    if (!order && patch === null) {
      continue;
    }
    proposals.push({
      title,
      why: textOf(record.why, 600),
      order: order || null,
      patch,
      acceptance: stringList(record.acceptance, 8, 300),
      verifyCommand:
        typeof record.verifyCommand === "string" && record.verifyCommand.trim()
          ? record.verifyCommand.trim().slice(0, 300)
          : null,
    });
  }
  return proposals;
}

/**
 * Reads the closing blocks of an answer: fenced blocks whose languages are `report`, `recap`,
 * `pending` and `proposals`. The last block of each kind wins; a block that never closes, or one
 * whose body reads as nothing, is not kept.
 */
export function parseClosingBlocks(answer: string): ParsedClosingBlocks {
  const bodies = new Map<BlockKind, string[]>();
  let open: { kind: BlockKind; lines: string[] } | null = null;
  for (const raw of answer.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (open && CLOSING_FENCE.test(line)) {
      const finished = bodies.get(open.kind) ?? [];
      finished.push(open.lines.join("\n").trim());
      bodies.set(open.kind, finished);
      open = null;
      continue;
    }
    const opening = line.match(OPENING_FENCE);
    if (opening) {
      if (open) {
        const finished = bodies.get(open.kind) ?? [];
        finished.push(open.lines.join("\n").trim());
        bodies.set(open.kind, finished);
      }
      open = { kind: opening[1]!.toLowerCase() as BlockKind, lines: [] };
      continue;
    }
    if (open) {
      open.lines.push(line);
    }
  }
  // A block that never closes is not read.

  const lastBody = (kind: BlockKind): string | null => {
    const finished = bodies.get(kind) ?? [];
    for (let index = finished.length - 1; index >= 0; index -= 1) {
      const body = finished[index];
      if (body) {
        return body;
      }
    }
    return null;
  };

  const reportHtml = lastBody("report");
  const recap = lastBody("recap");
  const pendingText = lastBody("pending");
  const proposalsText = lastBody("proposals");
  return {
    reportHtml,
    recap,
    pending: pendingText === null ? null : parsePendingBlock(pendingText),
    proposals: proposalsText === null ? [] : proposalsOf(proposalsText),
  };
}

export interface ClassifyRunEndInput {
  error: string | null;
  canceled: boolean;
  parsed: ParsedClosingBlocks;
  /** The report the run before this one wrote, for callers that compare pages. */
  previousReportHtml?: string | null;
}

/**
 * How a run ended, once its turn is over: failed or cancelled when the run failed or was
 * cancelled, pending when work was left running, done when a report was read, silent when none
 * was. `previousReportHtml` is carried for the comparison of pages, which marks a run unchanged
 * beside the end, never instead of it.
 */
export function classifyRunEnd(input: ClassifyRunEndInput): RoutineRunEnd | null {
  if (input.error) {
    return "failed";
  }
  if (input.canceled) {
    return "cancelled";
  }
  if (input.parsed.pending) {
    return "pending";
  }
  if (input.parsed.reportHtml) {
    return "done";
  }
  return "silent";
}

/** The reason a run carries when its occurrence was not run: the planned time, then the wake. */
export function buildMissedSentence(scheduledFor: string, wokeAt: string): string {
  return `Missed while the machine was not yet awake for long (planned for ${scheduledFor}, seen awake at ${wokeAt}).`;
}
