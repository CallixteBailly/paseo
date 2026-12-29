import type { SlimeMood, SlimeState } from "./types.js";

/**
 * What the line of status says, as a typed fact (spec: the companion's status line). The wording
 * is the app's; the order and the numbers are this module's, so every surface words the same
 * fact: the voice first, then the approvals, then what runs, then what is open, otherwise ready.
 */

export type SlimeStatus =
  | { kind: "listening" }
  | { kind: "thinking" }
  | { kind: "speaking" }
  | { kind: "approvals"; count: number }
  | { kind: "running"; running: number; open: number }
  | { kind: "sessions"; count: number }
  | { kind: "ready" };

/** The dot colour of a mood, as a status token the themes know. */
export type SlimeStatusDotTone = "success" | "running" | "warning" | "danger";

/**
 * The status of a Slime state. The voice states win, then what waits for the owner, then what
 * runs among what is open, then what is open, then ready. Pure: a test feeds a state and reads
 * the status.
 */
export function slimeStatusOf(state: SlimeState): SlimeStatus {
  if (state.mood === "listening") return { kind: "listening" };
  if (state.mood === "thinking") return { kind: "thinking" };
  if (state.mood === "speaking") return { kind: "speaking" };
  if (state.counts.approvals > 0) return { kind: "approvals", count: state.counts.approvals };
  if (state.counts.running > 0) {
    return { kind: "running", running: state.counts.running, open: state.counts.open };
  }
  if (state.counts.open > 0) return { kind: "sessions", count: state.counts.open };
  return { kind: "ready" };
}

/** The colour of the dot under a mood: at work the running blue, in error the red, else the calm green. */
export function slimeStatusDotToneOf(mood: SlimeMood): SlimeStatusDotTone {
  if (mood === "error") return "danger";
  if (mood === "needs_approval") return "warning";
  if (mood === "working" || mood === "listening" || mood === "thinking" || mood === "speaking") {
    return "running";
  }
  return "success";
}
