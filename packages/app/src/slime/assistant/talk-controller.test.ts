import { createDeferred } from "@/test-utils/deferred";
import { describe, expect, it } from "vitest";
import type { AudioCaptureStartFailure } from "@/audio";
import {
  SLIME_TALK_TARGET,
  TALK_HOLD_MAX_MS,
  TALK_PRESS_MAX_MS,
  TALK_QUIET_CONFIRM_MS,
  TALK_SILENCE_MS,
  TalkController,
  type TalkState,
} from "./talk-controller";

interface Harness {
  controller: TalkController;
  /** Feeds a partial to the controller, as the dictation would. */
  partial: (text: string, dictationId?: string) => void;
  /** Feeds a microphone level to the controller, as the dictation store publishes it. */
  level: (volume: number) => void;
  states: TalkState[];
  /** What the talk sent, with the host each order was heard on. */
  sent: Array<{ text: string; serverId: string }>;
  /** The keys of the targets the dictations were opened on, in order. */
  startedTargets: string[];
  /** The hosts the dictations were opened on, in order. */
  startedServers: string[];
  counts: () => { starts: number; confirms: number; cancels: number; stopReadings: number };
  /** Fires every timer the controller scheduled, in order, after advancing the clock. */
  advance: (ms: number) => void;
  /** Lets the queued steps of the controller run to their end. */
  settle: () => Promise<void>;
  /** Releases a start the harness holds in flight, for the cancel-while-starting test. */
  releaseStart?: () => void;
}

function harness(
  input: {
    startFailure?: AudioCaptureStartFailure | null;
    /** Holds every start in flight until `releaseStart` is called. */
    holdStarts?: boolean;
  } = {},
): Harness {
  let now = 1_000;
  const states: TalkState[] = [];
  const sent: Array<{ text: string; serverId: string }> = [];
  const startedTargets: string[] = [];
  const startedServers: string[] = [];
  const counts = { starts: 0, confirms: 0, cancels: 0, stopReadings: 0 };
  let partial: ((text: string, dictationId: string) => void) | null = null;
  let level: ((volume: number) => void) | null = null;
  const timers: Array<{ at: number; callback: () => void }> = [];
  const gate = input.holdStarts === true ? createDeferred<void>() : null;
  const controller = new TalkController({
    startDictation: async (target, serverId) => {
      counts.starts += 1;
      startedTargets.push(target.key);
      startedServers.push(serverId);
      if (gate !== null) {
        await gate.promise;
      }
      return input.startFailure ?? null;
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
    subscribeVolume: (listener) => {
      level = listener;
      return () => {};
    },
    send: (text, serverId) => {
      sent.push({ text, serverId });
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
    level: (volume) => level!(volume),
    states,
    sent,
    startedTargets,
    startedServers,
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
    releaseStart: gate ? () => gate.resolve() : undefined,
  };
}

describe("the controller of a talk", () => {
  it("a press ends 1 200 ms after its last partial, and not before", async () => {
    const app = harness();
    expect(app.controller.startTalk({ serverId: "srv", hold: false })).toBe(true);
    expect(app.controller.getState()).toBe("listening");
    expect(app.counts().stopReadings).toBe(1);
    app.partial("check the");
    app.advance(TALK_SILENCE_MS - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
    expect(app.controller.getState()).toBe("ending");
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

  it("a partial of another dictation never counts as a word", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    // The talk's own dictation is the first one heard: its words arm the silence.
    app.partial("check the", "d1");
    app.advance(600);
    // A partial of another id, a late stream of the talk before it or a foreign one, does not
    // push the end: the silence still runs from the talk's own last word.
    app.partial("a foreign word", "d2");
    app.advance(TALK_SILENCE_MS - 600 - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("a partial without a word neither starts nor pushes the end", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    // Blank partials with the clock running between them arm no silence: near the end of the
    // quiet net the press still waits, nothing armed by a blank.
    app.partial("   ", "d1");
    app.advance(100);
    app.partial("  ", "d1");
    app.advance(TALK_QUIET_CONFIRM_MS - 200);
    await app.settle();
    expect(app.counts().confirms).toBe(0);
    expect(app.counts().cancels).toBe(0);
    expect(app.controller.getState()).toBe("listening");
    // A word arms the end; a blank partial after it does not push it back.
    app.partial("check the", "d1");
    app.advance(600);
    app.partial("   ", "d1");
    app.advance(TALK_SILENCE_MS - 600 - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("the level of the microphone counts as a word, and ends a press on the silence alone", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    // No partial ever comes: the level alone says a word was heard.
    app.level(0.2);
    app.advance(TALK_SILENCE_MS - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
  });

  it("a new level pushes the end back, and a level below the word counts for nothing", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    app.level(0.2);
    app.advance(1_000);
    // A quiet room is not a word: the end keeps running from the word before it.
    app.level(0.05);
    app.advance(TALK_SILENCE_MS - 1_000 - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
    // A fresh level of speech pushes the end again.
    const other = harness();
    other.controller.startTalk({ serverId: "srv", hold: false });
    other.level(0.2);
    other.advance(1_000);
    other.level(0.3);
    other.advance(TALK_SILENCE_MS - 1);
    expect(other.counts().confirms).toBe(0);
    other.advance(1);
    await other.settle();
    expect(other.counts().confirms).toBe(1);
  });

  it("a press never outlives the cap of thirty seconds, whatever it heard", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    // The cap begins when the dictation opens: the queue is let run before the clock moves.
    await app.settle();
    // The owner goes on talking: every word pushes the silence back, but the cap never moves.
    for (let seconds = 0; seconds < 29; seconds += 1) {
      app.partial("still talking", "d1");
      app.advance(1_000);
      expect(app.counts().confirms).toBe(0);
    }
    // The last word arms one more silence; the cap of the press ends the talk before it.
    app.partial("still talking", "d1");
    app.advance(TALK_PRESS_MAX_MS - 29_000 - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
    expect(app.controller.getState()).toBe("ending");
  });

  it("a press that heard nothing at all for five seconds is confirmed all the same", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    // The quiet net begins when the dictation opens: the queue is let run before the clock.
    await app.settle();
    app.advance(TALK_QUIET_CONFIRM_MS - 1);
    expect(app.controller.getState()).toBe("listening");
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    // The quiet net confirms: what the engine makes of the quiet is the order, and a word the
    // level missed is what the engine transcribes. Nothing is sent before the final.
    expect(app.counts().confirms).toBe(1);
    expect(app.counts().cancels).toBe(0);
    expect(app.controller.getState()).toBe("ending");
    expect(app.sent).toEqual([]);
    // The empty answer of the daemon ends the talk, and a late final belongs to no talk.
    expect(app.controller.deliverFinal("")).toBe(true);
    expect(app.controller.getState()).toBe("idle");
    expect(app.controller.deliverFinal("a late word")).toBe(false);
    expect(app.sent).toEqual([]);
  });

  it("a silent press ends on the empty final", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    await app.settle();
    // The press heard nothing: the quiet net confirms it, the daemon answers empty, and
    // nothing is ever sent.
    app.advance(TALK_QUIET_CONFIRM_MS);
    await app.settle();
    expect(app.controller.getState()).toBe("ending");
    expect(app.controller.deliverFinal("   ")).toBe(true);
    expect(app.controller.getState()).toBe("idle");
    expect(app.sent).toEqual([]);
  });

  it("a word cancels the quiet net: a heard press is confirmed by the silence alone", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    await app.settle();
    app.level(0.2);
    // The silence of the press ends it long before the quiet net could: exactly one confirm.
    app.advance(TALK_QUIET_CONFIRM_MS + TALK_SILENCE_MS);
    await app.settle();
    expect(app.counts().cancels).toBe(0);
    expect(app.counts().confirms).toBe(1);
  });

  it("a hold ends at endTalk, and its cap of five minutes binds it too", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: true });
    // The cap of the hold begins when the dictation opens: the queue is let run first, so the
    // clock truly moves an armed timer.
    await app.settle();
    app.partial("check the nightly run");
    app.level(0.2);
    // A hold never ends on the silence and never hears the quiet net: but its own cap, longer
    // than a press, closes a hold whose release was lost to a change of focus.
    app.advance(TALK_HOLD_MAX_MS - TALK_PRESS_MAX_MS);
    await app.settle();
    expect(app.counts().confirms).toBe(0);
    expect(app.controller.getState()).toBe("listening");
    app.controller.endTalk();
    expect(app.controller.getState()).toBe("ending");
    await app.settle();
    expect(app.counts().confirms).toBe(1);

    // The cap of a hold that is never released: the talk confirms at five minutes alone.
    const lost = harness();
    lost.controller.startTalk({ serverId: "srv", hold: true });
    await lost.settle();
    lost.advance(TALK_HOLD_MAX_MS);
    await lost.settle();
    expect(lost.counts().confirms).toBe(1);
    expect(lost.controller.getState()).toBe("ending");
    // The cap of the press is still the short one: it never ended this hold before its own.
    expect(lost.counts().cancels).toBe(0);
  });

  it("a hold never ends on the quiet net: it ends at its release whatever it heard", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: true });
    await app.settle();
    app.advance(TALK_QUIET_CONFIRM_MS + TALK_SILENCE_MS);
    await app.settle();
    expect(app.counts().confirms).toBe(0);
    expect(app.controller.getState()).toBe("listening");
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

  it("a tap that heard nothing during the hold is bound by the quiet net of the press", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: true });
    await app.settle();
    app.advance(1_000);
    app.controller.switchToPress();
    // The press begins here: its quiet net runs from the switch, not from the hold, and it
    // confirms what the engine makes of the quiet.
    app.advance(TALK_QUIET_CONFIRM_MS - 1);
    expect(app.counts().confirms).toBe(0);
    app.advance(1);
    await app.settle();
    expect(app.counts().confirms).toBe(1);
    expect(app.counts().cancels).toBe(0);
    expect(app.controller.getState()).toBe("ending");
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

  it("the order left after the spoken shortcuts comes off goes whole to send, on the host heard", () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv-a", hold: false });
    // The runner of the spoken shortcuts registered its filter first: the talk receives what is
    // left of the order. An order that was only a phrase arrives as the empty remainder.
    expect(app.controller.deliverFinal("")).toBe(true);
    expect(app.controller.getState()).toBe("idle");
    expect(app.sent).toEqual([]);
    app.controller.startTalk({ serverId: "srv-a", hold: false });
    expect(app.controller.deliverFinal("check the nightly run")).toBe(true);
    expect(app.sent).toEqual([{ text: "check the nightly run", serverId: "srv-a" }]);
    // The next talk carries its own host to the order.
    app.controller.startTalk({ serverId: "srv-b", hold: false });
    expect(app.controller.deliverFinal("one more order")).toBe(true);
    expect(app.sent[1]).toEqual({ text: "one more order", serverId: "srv-b" });
  });

  it("the talk dictates on the host it was started on", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv-a", hold: false });
    await app.settle();
    expect(app.startedServers).toEqual(["srv-a"]);
    app.controller.endTalk();
    await app.settle();
    expect(app.controller.deliverFinal("done")).toBe(true);
    app.controller.startTalk({ serverId: "srv-b", hold: true });
    await app.settle();
    expect(app.startedServers[1]).toBe("srv-b");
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

  it("a start the microphone refused returns the talk to idle, and its timers are cleared", async () => {
    const app = harness({ startFailure: "startFailed" });
    expect(app.controller.startTalk({ serverId: "srv", hold: false })).toBe(true);
    expect(app.controller.getState()).toBe("listening");
    await app.settle();
    expect(app.controller.getState()).toBe("idle");
    expect(app.states).toEqual(["listening", "idle"]);
    // The nets were never armed, and nothing fires afterwards.
    app.advance(TALK_PRESS_MAX_MS + TALK_QUIET_CONFIRM_MS);
    await app.settle();
    expect(app.counts().confirms).toBe(0);
    expect(app.counts().cancels).toBe(0);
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

  it("a talk cancelled before its start runs never opens the dictation", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    app.controller.cancelTalk();
    await app.settle();
    // The start step went stale: the dictation is never opened, and no session is left behind.
    expect(app.counts().starts).toBe(0);
    expect(app.counts().cancels).toBe(1);
  });

  it("a talk cancelled while its start is in flight still lets go of the dictation", async () => {
    const app = harness({ holdStarts: true });
    app.controller.startTalk({ serverId: "srv", hold: false });
    // The start step is inside its await: the dictation is opening right now.
    await app.settle();
    expect(app.counts().starts).toBe(1);
    app.controller.cancelTalk();
    app.releaseStart?.();
    await app.settle();
    // The cancel queued behind the start runs: the dictation it opened is cancelled, and the
    // talk is forgotten, so a late final belongs to no talk.
    expect(app.counts().cancels).toBe(1);
    expect(app.controller.getState()).toBe("idle");
    expect(app.controller.deliverFinal("a late word")).toBe(false);
    expect(app.sent).toEqual([]);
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

  it("the talk dictates on its own target", async () => {
    const app = harness();
    app.controller.startTalk({ serverId: "srv", hold: false });
    await app.settle();
    expect(app.startedTargets).toEqual([SLIME_TALK_TARGET]);
  });
});
