import { describe, expect, it } from "vitest";
import {
  AVATAR_PHRASES,
  AVATAR_SAY_EVENT_LEAST_MS,
  AVATAR_SAY_SLEEP_EVERY,
  AVATAR_SAY_SOONEST_MS,
  AVATAR_SAY_SPREAD_MS,
  avatarPhrase,
  avatarSaySeconds,
  type AvatarOccasion,
} from "./phrases.js";

const OCCASIONS: readonly AvatarOccasion[] = [
  "idle",
  "working",
  "thinking",
  "needs_approval",
  "error",
  "standby",
  "listening",
  "done",
];

describe("AVATAR_PHRASES", () => {
  it("holds forty-nine phrases in each language over eight occasions", () => {
    for (const lang of ["fr", "en"] as const) {
      const total = OCCASIONS.reduce(
        (sum, occasion) => sum + AVATAR_PHRASES[occasion][lang].length,
        0,
      );
      expect(total).toBe(49);
    }
  });

  it("gives each occasion the same count in both languages", () => {
    for (const occasion of OCCASIONS) {
      expect(AVATAR_PHRASES[occasion].fr).toHaveLength(AVATAR_PHRASES[occasion].en.length);
    }
  });

  it("never counts nor names anything: no digit in any phrase", () => {
    for (const occasion of OCCASIONS) {
      for (const lang of ["fr", "en"] as const) {
        for (const phrase of AVATAR_PHRASES[occasion][lang]) {
          expect(phrase).not.toMatch(/\d/);
        }
      }
    }
  });
});

describe("avatarPhrase", () => {
  it("picks from the tick, so every Slime of a page says the same thing at the same moment", () => {
    const first = avatarPhrase("working", "fr", 0);
    expect(first).toBe(AVATAR_PHRASES.working.fr[1]);
    expect(avatarPhrase("working", "fr", 0)).toBe(first);
    expect(avatarPhrase("working", "fr", 1)).toBe(AVATAR_PHRASES.working.fr[2]);
    expect(avatarPhrase("working", "fr", AVATAR_PHRASES.working.fr.length)).toBe(first);
  });

  it("a fresh page at work says the same first phrase", () => {
    expect(avatarPhrase("working", "en", 0)).toBe("It is running.");
  });

  it("gives a phrase for a tick that is not a finite number", () => {
    // A counter not yet read reads as the first call, never as a phrase that does not exist.
    expect(avatarPhrase("working", "fr", Number.NaN)).toBe(AVATAR_PHRASES.working.fr[1]);
    expect(avatarPhrase("working", "en", Number.POSITIVE_INFINITY)).toBe("It is running.");
    expect(avatarPhrase("working", "en", Number.NEGATIVE_INFINITY)).toBe("It is running.");
    for (const occasion of OCCASIONS) {
      expect(typeof avatarPhrase(occasion, "fr", Number.NaN)).toBe("string");
    }
  });
});

describe("the clocks of the phrases", () => {
  it("a phrase every 26 to 56 seconds, one in four at standby, ten seconds apart at least at a change", () => {
    expect(AVATAR_SAY_SOONEST_MS).toBe(26_000);
    expect(AVATAR_SAY_SPREAD_MS).toBe(30_000);
    expect(AVATAR_SAY_SLEEP_EVERY).toBe(4);
    expect(AVATAR_SAY_EVENT_LEAST_MS).toBe(10_000);
  });

  it("shown for 1.6 s plus 55 ms a character, from 2.2 to 5", () => {
    expect(avatarSaySeconds("")).toBeCloseTo(2.2, 5);
    expect(avatarSaySeconds("Je veille.")).toBeCloseTo(2.2, 5);
    expect(avatarSaySeconds("x".repeat(20))).toBeCloseTo(2.7, 5);
    expect(avatarSaySeconds("x".repeat(200))).toBe(5);
  });
});
