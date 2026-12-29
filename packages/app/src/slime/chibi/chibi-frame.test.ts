import { describe, expect, it } from "vitest";
import { clipSecondsOf } from "@getpaseo/protocol/slime/chibis";
import { chibiFrameOf, type ChibiMoment } from "./chibi-frame";

/** A moment of the king at rest, with the clip named and its begin. */
function kingMoment(clip: string, startedAt: number, now: number): ChibiMoment {
  return {
    avatar: "king",
    mood: "idle",
    now,
    moodSince: 0,
    gesture: { clip, startedAt },
    blinkAt: null,
    reduceMotion: false,
  };
}

describe("the frame of a pack whose clip ends", () => {
  it("zooms the sheet of the mood back over 150 ms instead of popping", () => {
    // The leap of the king plays the sheet of its act once, at 0.32: it zooms in from the size of
    // rest, holds, and comes back.
    const startedAt = 10_000;
    const seconds = clipSecondsOf("king", "leap");
    expect(seconds).toBeGreaterThan(0.5);
    const during = chibiFrameOf(kingMoment("leap", startedAt, startedAt + 400));
    expect(during.pack?.sheet.kind).toBe("split");
    expect(during.pack?.scale).toBeCloseTo(0.32, 5);

    // 75 ms after the clip ended the sheet of rest is back, halfway of its zoom back.
    const endedAt = startedAt + seconds * 1000;
    const returning = chibiFrameOf(kingMoment("leap", startedAt, endedAt + 75));
    expect(returning.pack?.sheet.kind).toBe("idle");
    expect(returning.pack?.scale).toBeGreaterThan(0.27);
    expect(returning.pack?.scale).toBeLessThan(0.32);

    // 200 ms after the clip ended the zoom is over: the size of rest holds.
    const settled = chibiFrameOf(kingMoment("leap", startedAt, endedAt + 200));
    expect(settled.pack?.sheet.kind).toBe("idle");
    expect(settled.pack?.scale).toBeCloseTo(0.27, 5);
  });

  it("starts the zoom back at the size the clip stood at, the frame the clip ended on", () => {
    const startedAt = 20_000;
    const seconds = clipSecondsOf("king", "leap");
    const endedAt = startedAt + seconds * 1000;
    // At the end of the clip the zoom back begins where the clip stood, then eases to rest.
    const first = chibiFrameOf(kingMoment("leap", startedAt, endedAt));
    expect(first.pack?.sheet.kind).toBe("idle");
    expect(first.pack?.scale).toBeCloseTo(0.32, 5);
    // The pose of the return is the rest, and the face is the one of the mood.
    expect(first.pose.sx).toBe(1);
    expect(first.face).toBe("mood");
  });

  it("leaves a body gesture alone: the sheet of the mood was never replaced", () => {
    // A body gesture plays over the sheet of the mood; when it ends there is no zoom to make.
    const startedAt = 30_000;
    const seconds = clipSecondsOf("king", "wiggle");
    const over = chibiFrameOf(kingMoment("wiggle", startedAt, startedAt + seconds * 1000 + 40));
    expect(over.pack?.sheet.kind).toBe("idle");
    expect(over.pack?.scale).toBeCloseTo(0.27, 5);
    expect(over.pose.sx).toBe(1);
    expect(over.pose.dy).toBe(0);
  });
});
