import { SLIME_PALETTE, SLIME_TONE, toneHexOf } from "@getpaseo/protocol/slime/chibis";
import { slimeDotSeat } from "@getpaseo/protocol/slime/slime-state";
import type { SlimeMood, SlimeSession } from "@getpaseo/protocol/slime/types";

/**
 * What the Slime is painted with, pure so a test reads it: the tones of the registry, the same on
 * every theme, the seats of the dots on their arc, and the side the bubble says its phrase on.
 */

/** The colours of the registry the Slime draws with: the same on every theme. */
export const SLIME_COLORS = SLIME_PALETTE;

/** Mixes two #rrggbb colours: `ratio` of the second into the first. */
export function mixHex(first: string, second: string, ratio: number): string {
  const channelOf = (hex: string, index: number): number =>
    Number.parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
  const mixed = [0, 1, 2].map((channel) => {
    const from = channelOf(first, channel);
    const to = channelOf(second, channel);
    return Math.round(from + (to - from) * ratio);
  });
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** The colour the Slime draws with for the surfaces around it, read once from the theme. */
export interface SlimeSurroundings {
  /** The ground the widget stands on, as the theme paints it. */
  surface: string;
  /** The neutral border of the widget and its quick view. */
  border: string;
  /** Muted text. */
  muted: string;
}

/** The tone a mood wears, from the registry: grey at rest, yellow at work, pale while it thinks,
 * red on a failure. The same on every theme. */
export function slimeToneOf(mood: SlimeMood): string {
  return toneHexOf(mood);
}

/** The palette key whose colour a mood wears. */
export function slimeToneKeyOf(mood: SlimeMood): keyof typeof SLIME_PALETTE {
  return SLIME_TONE[mood];
}

/** One dot of the arc: where it sits from the centre of the body, and whether it is an open ring. */
export interface SlimeDot {
  /** Points from the centre of the body, y negative towards the top. */
  x: number;
  y: number;
  /** A session that waits for its owner is an open ring, not a full dot. */
  ring: boolean;
}

/** A dot per session on the arc, from 117 to 366 degrees at 52 pt, ten at most. */
export function slimeDotsOf(sessions: readonly SlimeSession[]): SlimeDot[] {
  return sessions.map((session, index) => {
    const seat = slimeDotSeat(index, sessions.length);
    return { x: seat.x, y: seat.y, ring: session.status === "waiting_approval" };
  });
}

/** The room the bubble needs above the head, in points: two lines and a tail. */
export const SLIME_BUBBLE_MIN_ABOVE = 70;

/** Where the bubble says its phrase: over the head, or beside it when nothing has room above. */
export function bubbleSideOf(
  availableAbove: number,
  needed: number = SLIME_BUBBLE_MIN_ABOVE,
): "above" | "beside" {
  return availableAbove >= needed ? "above" : "beside";
}
