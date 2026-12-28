import { describe, expect, it } from "vitest";
import type { LocalCommandKind } from "@getpaseo/protocol/slime/local-commands";
import { LiveShortcutsRunner, type TranscriptListener } from "./live-shortcuts-runner";

interface Harness {
  runner: LiveShortcutsRunner;
  listener: TranscriptListener;
  setEnabled: (enabled: boolean) => void;
  /** Fires every timer the runner scheduled, in order, after advancing the clock. */
  advance: (ms: number) => void;
  commands: LocalCommandKind[];
  remainders: string[];
}

function harness(): Harness {
  let now = 1_000;
  let enabled = true;
  const commands: LocalCommandKind[] = [];
  const remainders: string[] = [];
  let listener: TranscriptListener = { onPartial: () => {}, onFinal: () => {} };
  const timers: Array<{ at: number; callback: () => void }> = [];
  const runner = new LiveShortcutsRunner({
    isEnabled: () => enabled,
    now: () => now,
    schedule: (callback, delayMs) => {
      timers.push({ at: now + delayMs, callback });
      return () => {};
    },
    subscribeTranscripts: (value) => {
      listener = value;
      return () => {};
    },
    onCommand: (kind) => commands.push(kind),
    onRemainder: (text) => remainders.push(text),
  });
  return {
    runner,
    listener,
    commands,
    remainders,
    setEnabled: (value) => {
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
    app.listener.onPartial("Silence");
    expect(app.commands).toEqual([]);
    // No new partial inside the grace: the shortcut runs.
    app.advance(250);
    expect(app.commands).toEqual(["stop_speaking"]);
  });

  it("a phrase that begins a longer one waits 600 ms", () => {
    const app = harness();
    // "arrête" begins "arrête tout", of another meaning: the longer grace applies.
    app.listener.onPartial("Arrête");
    app.advance(250);
    expect(app.commands).toEqual([]);
    app.advance(350);
    expect(app.commands).toEqual(["stop_agent"]);
    // A plain phrase never waits that long.
    const plain = harness();
    plain.listener.onPartial("Cache le slime");
    plain.advance(250);
    expect(plain.commands).toEqual(["slime_hide"]);
  });

  it("the first run wins and a phrase runs once", () => {
    const app = harness();
    // "Stop" begins "stop all", of another kind: it waits the longer grace.
    app.listener.onPartial("stop");
    app.advance(600);
    expect(app.commands).toEqual(["stop_agent"]);
    // The same phrase again in the same request never runs twice.
    app.listener.onPartial("stop");
    app.advance(1_000);
    expect(app.commands).toEqual(["stop_agent"]);
    // A phrase that already ran wins over what the final text matches: nothing runs again.
    app.listener.onPartial("stop the");
    app.advance(1_000);
    expect(app.commands).toEqual(["stop_agent"]);
    // A new request starts from a clean slate.
    app.runner.reset();
    app.listener.onPartial("stop");
    app.advance(600);
    expect(app.commands).toEqual(["stop_agent", "stop_agent"]);
  });

  it("the phrases run never reach the final transcript", () => {
    const app = harness();
    app.listener.onPartial("arrête tout");
    app.advance(600);
    expect(app.commands).toEqual(["stop_all_agents"]);
    // The final is the same phrase: the first run wins, the remainder is empty.
    app.listener.onFinal("Arrête tout");
    expect(app.commands).toEqual(["stop_all_agents"]);
    expect(app.remainders).toEqual([""]);
    // A final that carries more than the phrase keeps the rest, without the phrase.
    const other = harness();
    other.listener.onPartial("stop");
    other.advance(600);
    expect(other.commands).toEqual(["stop_agent"]);
    // The politeness of the voice is normalized away with the phrase.
    other.listener.onFinal("Stop the server please");
    expect(other.remainders).toEqual(["the server"]);
    expect(other.commands).toEqual(["stop_agent"]);
  });

  it("does nothing while the setting is off", () => {
    const app = harness();
    app.setEnabled(false);
    app.listener.onPartial("stop");
    app.advance(1_000);
    expect(app.commands).toEqual([]);
    // A final while off runs nothing and leaks nothing.
    app.listener.onFinal("stop");
    expect(app.commands).toEqual([]);
    expect(app.remainders).toEqual([]);
  });
});
