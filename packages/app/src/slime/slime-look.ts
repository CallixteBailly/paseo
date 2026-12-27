import { slimeDotSeat } from "@getpaseo/protocol/slime/slime-state";
import type { SlimeMood, SlimeSession } from "@getpaseo/protocol/slime/types";

/**
 * What the Slime is painted with, pure so a test reads it: the tone of each mood, the seats of the
 * dots on their arc, and the side the bubble says its phrase on. The tones take what the theme of
 * the app has (its status bands, its ground and its ink) and the colours of the spec where the
 * theme has no equivalent.
 */

/** The colours the Slime draws with, read once from the theme of the app. */
export interface SlimePalette {
  /** The dark of the eyes and the outlines. */
  ink: string;
  /** The light of the bubble and the spark in an eye. */
  ivory: string;
  /** The tone of a mood at work, listening, speaking or waiting for its owner. */
  yellow: string;
  /** The same, lighter: the tone of a mood that thinks. */
  pale: string;
  /** The tone of a failure. */
  red: string;
  /** The tone at rest and in standby, from the spec. */
  grey: string;
  /** The ground the widget stands on, as the theme paints it. */
  surface: string;
  /** The neutral border of the widget and its quick view. */
  border: string;
  /** Muted text. */
  muted: string;
}

/** The grey of the spec: idle and standby wear it. */
export const SLIME_REST_GREY = "#827f76";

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

/** The palette of the Slime from the semantic colours of the theme (dark and light alike). */
export function slimePaletteOf(colors: {
  surface1: string;
  border: string;
  foreground: string;
  foregroundMuted: string;
  statusWarning: string;
  statusDanger: string;
}): SlimePalette {
  return {
    ink: colors.foreground,
    ivory: colors.surface1,
    yellow: colors.statusWarning,
    pale: mixHex(colors.statusWarning, colors.surface1, 0.45),
    red: colors.statusDanger,
    grey: SLIME_REST_GREY,
    surface: colors.surface1,
    border: colors.border,
    muted: colors.foregroundMuted,
  };
}

/** The tone a mood wears: grey at rest or in standby, yellow at work, pale while it thinks, red on a failure. */
export function slimeToneOf(mood: SlimeMood, palette: SlimePalette): string {
  if (mood === "error") return palette.red;
  if (mood === "thinking") return palette.pale;
  if (
    mood === "working" ||
    mood === "listening" ||
    mood === "speaking" ||
    mood === "needs_approval"
  ) {
    return palette.yellow;
  }
  return palette.grey;
}

/** True when the mood asks for brows raised and an O mouth: the owner must decide. */
export function slimeRaisesBrows(mood: SlimeMood): boolean {
  return mood === "needs_approval";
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
