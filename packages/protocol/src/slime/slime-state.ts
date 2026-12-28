import {
  SLIME_ARC,
  SLIME_DOTS_MAX,
  type SlimeCounts,
  type SlimeMood,
  type SlimeSession,
  type SlimeSessionStatus,
  type SlimeVoiceState,
} from "./types.js";
import { compareText } from "./text-order.js";

/** What the mood and the dots are computed from: every session, closed ones included. */
export interface SlimeSessionInput {
  id: string;
  status: SlimeSessionStatus;
  title?: string | null;
  lastActivityAt: string;
  /** A closed or archived session counts for nothing. */
  closed?: boolean;
}

const RANK: Record<SlimeSessionStatus, number> = {
  waiting_approval: 0,
  running: 1,
  error: 2,
  done: 3,
  rest: 4,
};

function isOpen(session: SlimeSessionInput): boolean {
  return session.closed !== true;
}

/**
 * The voice wins; then what waits for the owner; then what failed; then what runs; standby is
 * the calmest armed state and comes last.
 */
export function computeSlimeMood(input: {
  voiceState: SlimeVoiceState;
  sessions: readonly SlimeSessionInput[];
}): SlimeMood {
  if (input.voiceState === "listening") return "listening";
  if (input.voiceState === "speaking") return "speaking";
  if (input.voiceState === "thinking") return "thinking";
  const open = input.sessions.filter(isOpen);
  if (open.some((session) => session.status === "waiting_approval")) return "needs_approval";
  if (open.some((session) => session.status === "error")) return "error";
  if (open.some((session) => session.status === "running")) return "working";
  if (input.voiceState === "standby") return "standby";
  return "idle";
}

/** Waiting, running, error, then the rest; the latest first within a status; ten at most. */
export function rankSlimeSessions(sessions: readonly SlimeSessionInput[]): SlimeSession[] {
  return sessions
    .filter(isOpen)
    .sort(
      (left, right) =>
        RANK[left.status] - RANK[right.status] ||
        Date.parse(right.lastActivityAt) - Date.parse(left.lastActivityAt) ||
        // The order of the characters, not of a locale: the same on every machine.
        compareText(left.id, right.id),
    )
    .slice(0, SLIME_DOTS_MAX)
    .map((session) => ({ id: session.id, status: session.status, title: session.title ?? null }));
}

/** The approvals that wait, else the open sessions; nothing when both are zero. */
export function slimeBadge(
  counts: SlimeCounts,
): { text: string; tone: "approval" | "open" } | null {
  if (counts.approvals > 0) {
    return {
      text: counts.approvals > 99 ? "99+" : String(counts.approvals),
      tone: "approval",
    };
  }
  if (counts.open > 0) {
    return { text: counts.open > 99 ? "99+" : String(counts.open), tone: "open" };
  }
  return null;
}

/** The angle of the dot at `index` among `total`, from the start to the end of the arc. */
export function slimeDotAngle(index: number, total: number): number {
  if (total <= 1) return (SLIME_ARC.start + SLIME_ARC.end) / 2;
  return SLIME_ARC.start + ((SLIME_ARC.end - SLIME_ARC.start) * index) / (total - 1);
}

/** Where a dot sits, in points from the centre of the body. */
export function slimeDotSeat(index: number, total: number): { x: number; y: number } {
  const radians = (slimeDotAngle(index, total) * Math.PI) / 180;
  return { x: Math.cos(radians) * SLIME_ARC.radius, y: -Math.sin(radians) * SLIME_ARC.radius };
}
