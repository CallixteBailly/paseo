import { describe, expect, it } from "vitest";

import { slimeStatusDotToneOf, slimeStatusOf } from "./status";
import type { SlimeState } from "./types";

function state(input: Partial<SlimeState>): SlimeState {
  return {
    mood: "idle",
    sessions: [],
    counts: { approvals: 0, running: 0, open: 0 },
    routines: [],
    ready: true,
    ...input,
  };
}

describe("slimeStatusOf", () => {
  it("puts the voice first: listening, thinking, speaking", () => {
    expect(slimeStatusOf(state({ mood: "listening" }))).toEqual({ kind: "listening" });
    expect(slimeStatusOf(state({ mood: "thinking" }))).toEqual({ kind: "thinking" });
    expect(slimeStatusOf(state({ mood: "speaking" }))).toEqual({ kind: "speaking" });
    // The voice wins even while approvals wait.
    expect(
      slimeStatusOf(state({ mood: "listening", counts: { approvals: 2, running: 1, open: 3 } })),
    ).toEqual({
      kind: "listening",
    });
  });

  it("names the approvals before anything that runs or is open", () => {
    expect(
      slimeStatusOf(
        state({ mood: "needs_approval", counts: { approvals: 3, running: 2, open: 5 } }),
      ),
    ).toEqual({ kind: "approvals", count: 3 });
  });

  it("counts what runs among what is open", () => {
    expect(
      slimeStatusOf(state({ mood: "working", counts: { approvals: 0, running: 2, open: 5 } })),
    ).toEqual({ kind: "running", running: 2, open: 5 });
  });

  it("counts the open sessions when nothing runs", () => {
    expect(slimeStatusOf(state({ counts: { approvals: 0, running: 0, open: 4 } }))).toEqual({
      kind: "sessions",
      count: 4,
    });
  });

  it("says ready when nothing else is there", () => {
    expect(slimeStatusOf(state())).toEqual({ kind: "ready" });
    // A failed session is still an open one: it is said, not hidden.
    expect(
      slimeStatusOf(state({ mood: "error", counts: { approvals: 0, running: 0, open: 1 } })),
    ).toEqual({
      kind: "sessions",
      count: 1,
    });
  });
});

describe("slimeStatusDotToneOf", () => {
  it("maps the moods to the dot tones", () => {
    expect(slimeStatusDotToneOf("error")).toBe("danger");
    expect(slimeStatusDotToneOf("needs_approval")).toBe("warning");
    expect(slimeStatusDotToneOf("working")).toBe("running");
    expect(slimeStatusDotToneOf("listening")).toBe("running");
    expect(slimeStatusDotToneOf("thinking")).toBe("running");
    expect(slimeStatusDotToneOf("speaking")).toBe("running");
    expect(slimeStatusDotToneOf("idle")).toBe("success");
    expect(slimeStatusDotToneOf("standby")).toBe("success");
  });
});
