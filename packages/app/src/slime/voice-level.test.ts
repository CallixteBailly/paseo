import { describe, expect, it } from "vitest";
import {
  VOICE_ECHO_MS,
  VOICE_LIFT_SHARE,
  VOICE_LEVEL_ATTACK_MS,
  VOICE_LEVEL_RELEASE_MS,
  hearingOf,
  voiceLevelOf,
  voiceLevelStep,
} from "./voice-level";

describe("voiceLevelOf", () => {
  it("reads nothing under the floor, and a share of the way to a whole voice above it", () => {
    expect(voiceLevelOf(0)).toBe(0);
    expect(voiceLevelOf(0.03)).toBe(0);
    expect(voiceLevelOf(0.12)).toBeCloseTo((0.12 - 0.04) / (0.5 - 0.04), 5);
    expect(voiceLevelOf(0.5)).toBe(1);
    expect(voiceLevelOf(0.9)).toBe(1);
  });

  it("reads nothing from a level that is not a number", () => {
    expect(voiceLevelOf(Number.NaN)).toBe(0);
    expect(voiceLevelOf(-1)).toBe(0);
    expect(voiceLevelOf(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("voiceLevelStep", () => {
  it("reaches most of the way up in the attack, and down in the release", () => {
    const up = voiceLevelStep(0, 1, VOICE_LEVEL_ATTACK_MS);
    expect(up).toBeGreaterThan(0.6);
    expect(up).toBeLessThan(0.7);
    const down = voiceLevelStep(1, 0, VOICE_LEVEL_RELEASE_MS);
    expect(down).toBeLessThan(0.4);
    expect(down).toBeGreaterThan(0.3);
  });

  it("answers a rising voice faster than it lets one fall", () => {
    const elapsed = 40;
    expect(voiceLevelStep(0, 1, elapsed)).toBeGreaterThan(1 - voiceLevelStep(1, 0, elapsed));
  });

  it("never passes the voice it follows, and stays put without time", () => {
    expect(voiceLevelStep(0.2, 0.9, 10_000)).toBeLessThanOrEqual(0.9);
    expect(voiceLevelStep(0.9, 0.2, 10_000)).toBeGreaterThanOrEqual(0.2);
    expect(voiceLevelStep(0.4, 1, 0)).toBe(0.4);
    expect(voiceLevelStep(0.4, 1, -20)).toBe(0.4);
  });
});

describe("hearingOf", () => {
  const rest = { listening: true, level: 0, echo: 1, reduceMotion: false };

  it("while the microphone listens, the ring rests as it always drew", () => {
    const look = hearingOf(rest);
    expect(look.ring).toBe(true);
    expect(look.opacity).toBeCloseTo(0.6, 5);
    expect(look.width).toBeCloseTo(1.6, 5);
    expect(look.spread).toBe(0);
    expect(look.lift).toBe(0);
    expect(look.echo).toBe(0);
  });

  it("a loud voice brightens and thickens the ring, and lifts the body four hundredths", () => {
    const look = hearingOf({ ...rest, level: 1 });
    expect(look.opacity).toBeCloseTo(1, 5);
    expect(look.width).toBeCloseTo(3, 5);
    expect(look.spread).toBeCloseTo(2, 5);
    expect(look.lift).toBeCloseTo(VOICE_LIFT_SHARE, 5);
  });

  it("the ear in standby draws no ring while nothing is heard, one as something is, and lifts nothing", () => {
    const silent = hearingOf({ ...rest, listening: false, level: 0 });
    expect(silent.ring).toBe(false);
    expect(silent.opacity).toBe(0);

    const heard = hearingOf({ ...rest, listening: false, level: 0.5 });
    expect(heard.ring).toBe(true);
    expect(heard.opacity).toBeGreaterThan(0);
    expect(heard.opacity).toBeLessThan(hearingOf({ ...rest, listening: true, level: 0.5 }).opacity);
    // A body asleep stays on the ground, whatever the ear hears.
    expect(heard.lift).toBe(0);
  });

  it("under Reduce Motion the body stays on the ground and the ring keeps its ink", () => {
    const look = hearingOf({ ...rest, level: 1, reduceMotion: true });
    expect(look.lift).toBe(0);
    expect(look.opacity).toBeCloseTo(1, 5);
    expect(look.width).toBeCloseTo(3, 5);
  });

  it("an echo fades as it spreads, and is gone once it has", () => {
    const half = hearingOf({ ...rest, level: 1, echo: 0.5 });
    expect(half.echo).toBeCloseTo(0.25, 5);
    expect(half.echoSpread).toBeCloseTo(0.5, 5);
    expect(hearingOf({ ...rest, level: 1, echo: 1 }).echo).toBe(0);
    expect(hearingOf({ ...rest, level: 1, echo: 0 }).echo).toBeCloseTo(0.5, 5);
  });

  it("reads a level out of range as its nearest bound", () => {
    expect(hearingOf({ ...rest, level: 7 }).opacity).toBeCloseTo(1, 5);
    expect(hearingOf({ ...rest, level: -2 }).opacity).toBeCloseTo(0.6, 5);
  });

  it("keeps the echo short enough to read as an answer", () => {
    expect(VOICE_ECHO_MS).toBeLessThanOrEqual(200);
  });
});
