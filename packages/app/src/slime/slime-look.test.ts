import { describe, expect, it } from "vitest";
import { slimeDotSeat } from "@getpaseo/protocol/slime/slime-state";
import type { SlimeMood, SlimeSession } from "@getpaseo/protocol/slime/types";
import {
  SLIME_REST_GREY,
  bubbleSideOf,
  mixHex,
  slimeDotsOf,
  slimePaletteOf,
  slimeToneOf,
} from "./slime-look";

function session(id: string, status: SlimeSession["status"]): SlimeSession {
  return { id, status, title: null };
}

const PALETTE = slimePaletteOf({
  surface1: "#101010",
  border: "#202020",
  foreground: "#eeeeee",
  foregroundMuted: "#999999",
  statusWarning: "#c09664",
  statusDanger: "#d8847b",
});

describe("slime look", () => {
  it("a dot per session on the arc from 117 to 366 degrees", () => {
    const dots = slimeDotsOf([
      session("a", "running"),
      session("b", "running"),
      session("c", "rest"),
      session("d", "error"),
      session("e", "done"),
    ]);
    expect(dots).toHaveLength(5);
    // Every dot sits where the protocol seats it: the first at 117 degrees, the last at 366.
    for (const [index, dot] of dots.entries()) {
      expect(dot).toEqual({ ...slimeDotSeat(index, 5), ring: false });
    }
    expect(dots[0]).toEqual({ ...slimeDotSeat(0, 5), ring: false });
    // A single dot sits at the middle of the arc.
    expect(slimeDotsOf([session("a", "running")])[0]).toEqual({
      ...slimeDotSeat(0, 1),
      ring: false,
    });
  });

  it("a session that waits for the owner is an open ring", () => {
    const dots = slimeDotsOf([
      session("ask", "waiting_approval"),
      session("run", "running"),
      session("fail", "error"),
    ]);
    expect(dots.map((dot) => dot.ring)).toEqual([true, false, false]);
  });

  it("the tone of each mood", () => {
    const tones: Record<SlimeMood, string> = {
      idle: SLIME_REST_GREY,
      standby: SLIME_REST_GREY,
      working: PALETTE.yellow,
      listening: PALETTE.yellow,
      speaking: PALETTE.yellow,
      needs_approval: PALETTE.yellow,
      thinking: PALETTE.pale,
      error: PALETTE.red,
    };
    for (const [mood, tone] of Object.entries(tones)) {
      expect(slimeToneOf(mood as SlimeMood, PALETTE)).toBe(tone);
    }
    // The pale step is the yellow lightened towards the ground, never another hue.
    expect(PALETTE.pale).toBe(mixHex(PALETTE.yellow, PALETTE.surface, 0.45));
  });

  it("the bubble goes beside when there is no room above", () => {
    expect(bubbleSideOf(120)).toBe("above");
    expect(bubbleSideOf(70)).toBe("above");
    expect(bubbleSideOf(69)).toBe("beside");
    expect(bubbleSideOf(0)).toBe("beside");
    // The caller may name the room the bubble needs.
    expect(bubbleSideOf(50, 40)).toBe("above");
    expect(bubbleSideOf(50, 60)).toBe("beside");
  });

  it("mixes hex colours by channel", () => {
    expect(mixHex("#000000", "#ffffff", 0)).toBe("#000000");
    expect(mixHex("#000000", "#ffffff", 1)).toBe("#ffffff");
    expect(mixHex("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mixHex("#102030", "#ffffff", 0)).toBe("#102030");
  });
});
