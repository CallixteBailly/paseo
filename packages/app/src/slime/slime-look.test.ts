import { describe, expect, it } from "vitest";
import { SLIME_PALETTE } from "@getpaseo/protocol/slime/chibis";
import { slimeDotSeat } from "@getpaseo/protocol/slime/slime-state";
import type { SlimeSession } from "@getpaseo/protocol/slime/types";
import { bubbleSideOf, mixHex, slimeDotsOf, slimeToneKeyOf, slimeToneOf } from "./slime-look";

function session(id: string, status: SlimeSession["status"]): SlimeSession {
  return { id, status, title: null };
}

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

  it("the tone of each mood, from the registry and never from the theme", () => {
    // The tones are the fixed palette of the registry, the same on every theme.
    expect(slimeToneKeyOf("idle")).toBe("grey");
    expect(slimeToneKeyOf("standby")).toBe("grey");
    expect(slimeToneKeyOf("working")).toBe("yellow");
    expect(slimeToneKeyOf("listening")).toBe("yellow");
    expect(slimeToneKeyOf("speaking")).toBe("yellow");
    expect(slimeToneKeyOf("needs_approval")).toBe("yellow");
    expect(slimeToneKeyOf("thinking")).toBe("yellowText");
    expect(slimeToneKeyOf("error")).toBe("red");
    expect(slimeToneOf("idle")).toBe(SLIME_PALETTE.grey);
    expect(slimeToneOf("working")).toBe(SLIME_PALETTE.yellow);
    expect(slimeToneOf("thinking")).toBe(SLIME_PALETTE.yellowText);
    expect(slimeToneOf("error")).toBe(SLIME_PALETTE.red);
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
