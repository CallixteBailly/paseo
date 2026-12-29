import { describe, expect, it } from "vitest";
import type { LocalCommandKind } from "@getpaseo/protocol/slime/local-commands";
import { LiveShortcutsRunner } from "./live-shortcuts-runner";

interface Harness {
  runner: LiveShortcutsRunner;
  onPartial: (text: string, dictationId: string) => void;
  setEnabled: (enabled: boolean) => void;
  /** Fires every timer the runner scheduled, in order, after advancing the clock. */
  advance: (ms: number) => void;
  commands: LocalCommandKind[];
}

function harness(): Harness {
  let now = 1_000;
  let enabled = true;
  const commands: LocalCommandKind[] = [];
  let onPartial: (text: string, dictationId: string) => void = () => {};
  const timers: Array<{ at: number; callback: () => void }> = [];
  const runner = new LiveShortcutsRunner({
    isEnabled: () => enabled,
    now: () => now,
    schedule: (callback, delayMs) => {
      timers.push({ at: now + delayMs, callback });
      return () => {};
    },
    subscribePartials: (listener) => {
      onPartial = listener;
      return () => {};
    },
    onCommand: (kind) => commands.push(kind),
  });
  return {
    runner,
    onPartial,
    commands,
    setEnabled: (value: boolean) => {
      enabled = value;
    },
    advance: (ms: number) => {
      const until = now + ms;
      for (const timer of timers.splice(0)) {
        if (timer.at <= until) {
          now = Math.max(now, timer.at);
          timer.callback();
        } else {
          timers.push(timer);
        }
      }
      now = until;
    },
  };
}

describe("the runner of the spoken shortcuts", () => {
  it("a known phrase runs on a partial after 250 ms", () => {
    const app = harness();
    // "Silence" begins no longer phrase: the short grace applies.
    app.onPartial("Silence", "d1");
    expect(app.commands).toEqual([]);
    // No new partial inside the grace: the shortcut runs.
    app.advance(250);
    expect(app.commands).toEqual(["stop_speaking"]);
  });

  it("a phrase that begins a longer one waits 600 ms", () => {
    const app = harness();
    // "arrête" begins "arrête tout", of another meaning: the longer grace applies.
    app.onPartial("Arrête", "d1");
    app.advance(250);
    expect(app.commands).toEqual([]);
    app.advance(350);
    expect(app.commands).toEqual(["stop_agent"]);
    // A plain phrase never waits that long.
    const plain = harness();
    plain.onPartial("Cache le slime", "d1");
    plain.advance(250);
    expect(plain.commands).toEqual(["slime_hide"]);
  });

  it("the first run wins and a phrase runs once within a dictation", () => {
    const app = harness();
    // "Stop" begins "stop all", of another kind: it waits the longer grace.
    app.onPartial("stop", "d1");
    app.advance(600);
    expect(app.commands).toEqual(["stop_agent"]);
    // The same phrase again in the same dictation never runs twice.
    app.onPartial("stop", "d1");
    app.advance(1_000);
    expect(app.commands).toEqual(["stop_agent"]);
    // A new dictation is a new request: the phrase runs again, with no reset by hand.
    app.onPartial("stop", "d2");
    app.advance(600);
    expect(app.commands).toEqual(["stop_agent", "stop_agent"]);
  });

  it("the phrases run never reach the final transcript", () => {
    const app = harness();
    app.onPartial("arrête tout", "d1");
    app.advance(600);
    expect(app.commands).toEqual(["stop_all_agents"]);
    // The final is the same phrase: the first run wins, the remainder is empty.
    expect(app.runner.applyFinal("Arrête tout")).toBe("");
    expect(app.commands).toEqual(["stop_all_agents"]);
    // A final that carries more than the phrase keeps the rest, without the phrase.
    const other = harness();
    other.onPartial("stop", "d1");
    other.advance(600);
    expect(other.commands).toEqual(["stop_agent"]);
    // The politeness of the voice is normalized away with the phrase.
    expect(other.runner.applyFinal("Stop the server please")).toBe("the server");
    expect(other.commands).toEqual(["stop_agent"]);
  });

  it("two dictations in a row run the phrase and strip it each time", () => {
    const app = harness();
    app.onPartial("stop", "d1");
    app.advance(600);
    expect(app.commands).toEqual(["stop_agent"]);
    expect(app.runner.applyFinal("Stop")).toBe("");
    // A second dictation, with no reset by hand: the phrase is not spent.
    app.onPartial("stop", "d2");
    app.advance(600);
    expect(app.commands).toEqual(["stop_agent", "stop_agent"]);
    expect(app.runner.applyFinal("Stop")).toBe("");
    expect(app.commands).toEqual(["stop_agent", "stop_agent"]);
  });

  it("a pending phrase of a dictation that never finished never runs in the next one", () => {
    const app = harness();
    // "Arrête" is pending for the longer grace; a new dictation begins with another order.
    app.onPartial("Arrête", "d1");
    app.onPartial("Cache le slime", "d2");
    app.advance(600);
    expect(app.commands).toEqual(["slime_hide"]);
  });

  it("a window that may not run the command still spends the phrase and strips it from the final", () => {
    const app = harness();
    // A window that does not carry the voice follows the dictation but executes nothing.
    app.setEnabled(false);
    app.onPartial("stop", "d1");
    app.advance(1_000);
    expect(app.commands).toEqual([]);
    // The phrase the tracker decided is spent all the same: the final delivers the rest only,
    // so the dictated order never carries a command another window ran.
    expect(app.runner.applyFinal("Stop the server please")).toBe("the server");
    expect(app.commands).toEqual([]);
    // A final that is the phrase alone delivers nothing at all.
    const other = harness();
    other.setEnabled(false);
    other.onPartial("Cache le slime", "d1");
    other.advance(1_000);
    expect(other.runner.applyFinal("Cache le slime")).toBe("");
    expect(other.commands).toEqual([]);
  });
});
