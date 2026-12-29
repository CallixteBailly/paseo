import { describe, expect, it } from "vitest";
import type { AudioCaptureStartFailure } from "@/audio";
import {
  SLIME_TALK_TARGET,
  TalkController,
  TALK_SILENCE_MS,
  type TalkState,
} from "./talk-controller";

interface Harness {
  controller: TalkController;
  /** Feeds a partial to the controller, as the dictation would. */
  partial: (text: string, dictationId?: string) => void;
  states: TalkState[];
  sent: string[];
  /** The keys of the targets the dictations were opened on, in order. */
  startedTargets: string[];
  counts: () => { starts: number; confirms: number; cancels: number; stopReadings: number };
  /** Fires every timer the controller scheduled, in order, after advancing the clock. */
  advance: (ms: number) => void;
  /** Lets the queued steps of the controller run to their end. */
  settle: () => Promise<void>;
}

function harness(startFailure: AudioCaptureStartFailure | null = null): Harness {
  let now = 1_000;
  const states: TalkState[] = [];
  const sent: string[] = [];
  const startedTargets: string[] = [];
  const counts = { starts: 0, confirms: 0, cancels: 0, stopReadings: 0 };
  let partial: ((text: string, dictationId: string) => void) | null = null;
  const timers: Array<{ at: number; callback: () => void }> = [];
  const controller = new TalkController({
    startDictation: async (target) => {
      counts.starts += 1;
      startedTargets.push(target.key);
      return startFailure;
    },
    confirmDictation: async () => {
      counts.confirms += 1;
    },
    cancelDictation: async () => {
      counts.cancels += 1;
    },
    subscribePartials: (listener) => {
      partial = listener;
      return () => {};
    },
    send: (text) => {
      sent.push(text);
    },
    stopReading: () => {
      counts.stopReadings += 1;
    },
    onState: (state) => {
      states.push(state);
    },
    now: () => now,
    setTimer: (callback, delayMs) => {
      const timer = { at: now + delayMs, callback };
      timers.push(timer);
      return {
        cancel: () => {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
        },
      };
    },
    clearTimer: (timer) => {
      timer.cancel();
    },
  });
  return {
    controller,
    partial: (text, dictationId) => partial!(text, dictationId ?? "d1"),
    states,
    sent,
    startedTargets,
    counts: () => counts,
    advance: (ms) => {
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
    settle: async () => {
      // Enough turns for a queued step behind another one to run to its end.
      for (let turns = 0; turns < 10; turns += 1) {
        await Promise.resolve();
      }
    },
  };
}

describe("the controller of a talk", () => {
  it("a press ends 1 200 ms after its last partial, and not before", async () => {
    const app = harness();
    expect(app.controller.startTalk({ serverId: "srv", hold: false })).toBe(true);
    expect(app.controller.getState()).toBe("listening");
    expect(app.counts().stopReadings).toBe(1);
    // The end waits for a first word: silence heard before any word never ends the talk.
    app.advance(10_000);
    await app.settle();
    expect(app.counts().confirms).toBe(0);
    app.partial("check the");
    app.advance(TALK_SILENCE_MS - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
    expect(app.controller.getState()).toBe("ending");
    // The talk target is the talk's own: no composer, no draft.
    expect(app.states).toEqual(["listening", "ending"]);
  });

  it("a new partial pushes the end of a press back", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    app.partial("check the");
    app.advance(1_000);
    app.partial("nightly run");
    app.advance(TALK_SILENCE_MS - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("a partial without a word neither starts nor pushes the end", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    app.partial("check the");
    app.partial("   ");
    app.advance(TALK_SILENCE_MS - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("a hold ends at endTalk and never by itself", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: true });
    app.partial("check the nightly run");
    app.advance(60_000);
    expect(app.counts().confirms).toBe(0);
    app.controller.endTalk();
    expect(app.controller.getState()).toBe("ending");
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("a hold released within the length of a tap carries on and ends on the silence", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: true });
    app.partial("check the");
    app.advance(100);
    app.controller.switchToPress();
    // The words heard during the hold count: the silence runs from them, not from the switch.
    app.advance(TALK_SILENCE_MS - 101);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("a tap whose words are older than the silence ends at the release", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: true });
    app.partial("check the");
    app.advance(2_000);
    app.controller.switchToPress();
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("a press that hears nothing ends on the empty final, and nothing is sent", () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    expect(app.controller.deliverFinal("   ")).toBe(true);
    expect(app.controller.getState()).toBe("idle");
    expect(app.sent).toEqual([]);
    // The final of another dictation after that belongs to no talk: it passes through.
    expect(app.controller.deliverFinal("a typed order")).toBe(false);
    expect(app.sent).toEqual([]);
  });

  it("the order left after the spoken shortcuts comes off goes whole to send", () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    // The runner of the spoken shortcuts registered its filter first: the talk receives what is
    // left of the order. An order that was only a phrase arrives as the empty remainder.
    expect(app.controller.deliverFinal("")).toBe(true);
    expect(app.controller.getState()).toBe("idle");
    expect(app.sent).toEqual([]);
    app.controller.startTalk({ serverId: "srv", hold: false });
    expect(app.controller.deliverFinal("check the nightly run")).toBe(true);
    expect(app.sent).toEqual(["check the nightly run"]);
  });

  it("a cancelled talk confirms nothing and sends nothing", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    app.partial("check the nightly run");
    app.controller.cancelTalk();
    expect(app.controller.getState()).toBe("idle");
    await app.settle();
    expect(app.counts().cancels).toBe(1);
    expect(app.counts().confirms).toBe(0);
    // The talk is forgotten: a final of its own dictation that still arrived belongs to no talk.
    expect(app.controller.deliverFinal("check the nightly run")).toBe(false);
    expect(app.sent).toEqual([]);
  });

  it("a dictation that ends empty or failed returns the talk to idle without sending", () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    app.partial("check the");
    app.controller.dictationEndedWithoutFinal();
    expect(app.controller.getState()).toBe("idle");
    expect(app.controller.deliverFinal("check the")).toBe(false);
    expect(app.sent).toEqual([]);
  });

  it("a start the microphone refused returns the talk to idle", async () => {
    const app = harness("startFailed");
    expect(app.controller.startTalk({ serverId: "srv", hold: false })).toBe(true);
    expect(app.controller.getState()).toBe("listening");
    await app.settle();
    expect(app.controller.getState()).toBe("idle");
    expect(app.states).toEqual(["listening", "idle"]);
  });

  it("a talk without a host is refused", () => {
    const app = harness();
    expect(app.controller.startTalk({ serverId: "   ", hold: false })).toBe(false);
    expect(app.controller.getState()).toBe("idle");
    expect(app.counts().starts).toBe(0);
  });

  it("a second startTalk while one runs is refused, and the first talk is kept", async () => {
    const app = harness();
    expect(app.controller.startTalk({ serverId: "srv", hold: true })).toBe(true);
    expect(app.controller.startTalk({ serverId: "srv", hold: false })).toBe(false);
    await app.settle();
    expect(app.counts().starts).toBe(1);
    expect(app.counts().stopReadings).toBe(1);
    app.controller.endTalk();
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("a talk cancelled while its start is still on its way never opens the dictation", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    app.controller.cancelTalk();
    await app.settle();
    // The start step went stale: the dictation is never opened, and no session is left behind.
    expect(app.counts().starts).toBe(0);
    expect(app.counts().cancels).toBe(1);
  });

  it("a talk ended while its start is still on its way still confirms the dictation", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: true });
    app.controller.endTalk();
    await app.settle();
    expect(app.counts().starts).toBe(1);
    expect(app.counts().confirms).toBe(1);
    expect(app.controller.getState()).toBe("ending");
  });

  it("the state reaches the one listener of the wiring and the subscribers alike", () => {
    const app = harness();
    const seen: TalkState[] = [];
    const unsubscribe = app.controller.subscribe((state) => seen.push(state));
    app.controller.startTalk({ serverId: "srv", hold: false });
    app.controller.endTalk();
    app.controller.deliverFinal("done");
    unsubscribe();
    app.controller.startTalk({ serverId: "srv", hold: false });
    expect(seen).toEqual(["listening", "ending", "idle"]);
  });

  it("the talk targets its own dictation, without a composer", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    await app.settle();
    expect(app.startedTargets).toEqual([SLIME_TALK_TARGET]);
  });
});
