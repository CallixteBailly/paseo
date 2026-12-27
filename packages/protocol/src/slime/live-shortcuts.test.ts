import { describe, expect, it } from "vitest";
import { LIVE_GRACE_MS, LIVE_GRACE_PREFIX_MS, LiveShortcutTracker } from "./live-shortcuts.js";

describe("LiveShortcutTracker", () => {
  it("runs a known phrase on a partial after the grace, unless a new partial comes", () => {
    const tracker = new LiveShortcutTracker();
    const first = tracker.onPartial("cache le slime", 1000);
    expect(first).toEqual({ dueAt: 1000 + LIVE_GRACE_MS });
    expect(tracker.onTick(1000 + LIVE_GRACE_MS - 1)).toEqual({});
    expect(tracker.onTick(1000 + LIVE_GRACE_MS)).toEqual({ run: { kind: "slime_hide" } });
    expect(LIVE_GRACE_MS).toBe(250);
  });

  it("waits the longer grace for a phrase that begins a longer phrase of another meaning", () => {
    const tracker = new LiveShortcutTracker();
    expect(tracker.onPartial("arrete", 0)).toEqual({ dueAt: LIVE_GRACE_PREFIX_MS });
    expect(LIVE_GRACE_PREFIX_MS).toBe(600);
    expect(tracker.onTick(599)).toEqual({});
    expect(tracker.onTick(600)).toEqual({ run: { kind: "stop_agent" } });
  });

  it("the owner went on talking: a longer partial that matches nothing cancels the pending run", () => {
    const tracker = new LiveShortcutTracker();
    tracker.onPartial("arrete", 0);
    expect(tracker.onPartial("arrete le serveur et relance", 100)).toEqual({});
    expect(tracker.onTick(5000)).toEqual({});
  });

  it("a phrase that begins a longer phrase of another meaning runs the longer one when it comes", () => {
    const tracker = new LiveShortcutTracker();
    tracker.onPartial("arrete", 0);
    expect(tracker.onPartial("arrete tout", 100)).toEqual({ dueAt: 100 + LIVE_GRACE_MS });
    expect(tracker.onTick(100 + LIVE_GRACE_MS)).toEqual({ run: { kind: "stop_all_agents" } });
  });

  it("a phrase runs once per request", () => {
    const tracker = new LiveShortcutTracker();
    tracker.onPartial("stop", 0);
    tracker.onTick(LIVE_GRACE_PREFIX_MS);
    expect(tracker.onPartial("stop", 2000)).toEqual({});
    expect(tracker.onTick(9000)).toEqual({});
  });

  it("the final transcript carries the remainder, never a phrase that already ran", () => {
    const tracker = new LiveShortcutTracker();
    tracker.onPartial("cache le slime", 0);
    tracker.onTick(LIVE_GRACE_MS);
    expect(tracker.onFinal("cache le slime", 1000)).toEqual({ remainder: "" });
  });

  it("the final matches a phrase at once, without a grace, the longest first", () => {
    const tracker = new LiveShortcutTracker();
    expect(tracker.onFinal("arrete tout s il te plait", 0)).toEqual({
      run: { kind: "stop_all_agents" },
      remainder: "",
    });
    expect(tracker.onFinal("ouvre les projets", 0)).toEqual({
      run: { kind: "open_projects" },
      remainder: "",
    });
  });

  it("an order that is not a phrase goes on whole to the agent", () => {
    const tracker = new LiveShortcutTracker();
    expect(tracker.onFinal("ajoute un test pour la fonction", 0)).toEqual({
      remainder: "ajoute un test pour la fonction",
    });
  });

  it("reset forgets what ran", () => {
    const tracker = new LiveShortcutTracker();
    tracker.onFinal("stop", 0);
    tracker.reset();
    expect(tracker.onFinal("stop", 0)).toEqual({ run: { kind: "stop_agent" }, remainder: "" });
  });

  it("an empty or blank partial decides nothing", () => {
    const tracker = new LiveShortcutTracker();
    expect(tracker.onPartial("   ", 0)).toEqual({});
    expect(tracker.onFinal("   ", 0)).toEqual({ remainder: "" });
  });
});
