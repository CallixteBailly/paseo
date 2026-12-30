import { describe, expect, it } from "vitest";
import { CHIBI_FRAME_MS } from "./chibi/chibi-frame";
import { HEARING_AT_REST, hearingTick, hearingSettled } from "./use-slime-hearing";
import { VOICE_ECHO_MS } from "./voice-level";

/** The level of the microphone of a whole voice, and of a faint one. */
const LOUD = 0.5;
const FAINT = 0.1;
const FRAME = CHIBI_FRAME_MS;

type Memory = Parameters<typeof hearingTick>[0];

/** Runs the loop from a memory for a number of ticks, and answers where it stands. */
function run(memory: Memory, volume: number, from: number, ticks: number) {
  let at = from;
  let current = memory;
  let hearing = { level: 0, echo: 1 };
  for (let tick = 0; tick < ticks; tick += 1) {
    const next = hearingTick(current, volume, at);
    current = next.memory;
    hearing = next.hearing;
    at += FRAME;
  }
  return { memory: current, hearing, at };
}

describe("hearingTick", () => {
  it("hears nothing while the microphone publishes nothing", () => {
    const first = hearingTick(HEARING_AT_REST, 0, 1000);
    expect(first.hearing).toEqual({ level: 0, echo: 1 });
    expect(first.memory.shown).toBe(0);
    expect(hearingSettled(first.memory, 0)).toBe(true);
  });

  it("answers a voice at once: the level rises in the attack, and a surge echoes", () => {
    const first = hearingTick(HEARING_AT_REST, LOUD, 1000);
    expect(first.hearing.level).toBeGreaterThan(0.4);
    expect(first.hearing.level).toBeLessThan(0.5);
    expect(first.hearing.echo).toBe(0);
    expect(first.memory.echoAt).toBe(1000);
  });

  it("lets the echo spread out and fade over its own time", () => {
    const first = hearingTick(HEARING_AT_REST, LOUD, 1000);
    // A quarter of its time in, the echo spread a quarter of its way.
    const quarter = hearingTick(first.memory, LOUD, 1000 + VOICE_ECHO_MS * 0.25);
    expect(quarter.hearing.echo).toBeCloseTo(0.25, 5);
    // Five frames in, it is nearly gone; two more and it is gone.
    const spread = run(first.memory, LOUD, 1000 + FRAME, 5);
    expect(spread.hearing.echo).toBeLessThan(1);
    expect(spread.hearing.echo).toBeGreaterThan(0.9);
    const gone = run(spread.memory, LOUD, spread.at, 2);
    expect(gone.hearing.echo).toBe(1);
    expect(gone.memory.echoAt).toBeNull();
  });

  it("does not echo a second surge before the first echo faded", () => {
    const first = hearingTick(HEARING_AT_REST, LOUD, 1000);
    // A frame later the level is still low: the same voice reads as a surge again.
    const soon = hearingTick(first.memory, LOUD, 1000 + FRAME);
    expect(soon.memory.echoAt).toBe(1000);
    // Once the echo faded, the level has all but reached the voice: a frame moves it less than a
    // surge, so a voice that holds never echoes again.
    const later = run(soon.memory, LOUD, 1000 + 2 * FRAME, 8);
    expect(later.hearing.level).toBeCloseTo(1, 2);
    expect(later.hearing.echo).toBe(1);
    expect(later.memory.echoAt).toBeNull();
  });

  it("does not echo a voice that rises slowly", () => {
    // A faint voice lifts the level a little: no jump, no echo.
    const first = hearingTick(HEARING_AT_REST, FAINT, 1000);
    expect(first.hearing.level).toBeGreaterThan(0);
    expect(first.memory.echoAt).toBeNull();
  });

  it("follows the level up to the voice, and never past it", () => {
    const { hearing } = run(HEARING_AT_REST, LOUD, 1000, 60);
    expect(hearing.level).toBeCloseTo(1, 3);
  });

  it("falls back to silence in the release once the microphone is off, and settles", () => {
    const loud = run(HEARING_AT_REST, LOUD, 1000, 60);
    expect(hearingSettled(loud.memory, 0)).toBe(false);
    // Ten frames off: a third of a second, and the level is an eighth of what it was.
    const half = run(loud.memory, 0, loud.at, 10);
    expect(half.hearing.level).toBeGreaterThan(0.1);
    expect(half.hearing.level).toBeLessThan(0.2);
    const quiet = run(half.memory, 0, half.at, 60);
    expect(quiet.hearing).toEqual({ level: 0, echo: 1 });
    expect(hearingSettled(quiet.memory, 0)).toBe(true);
  });

  it("reads a level off as silence, whatever the last voice was", () => {
    const loud = run(HEARING_AT_REST, LOUD, 1000, 60);
    expect(hearingTick(loud.memory, Number.NaN, loud.at).hearing.level).toBeLessThan(1);
  });
});
