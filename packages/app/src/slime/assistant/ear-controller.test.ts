import { describe, expect, it } from "vitest";
import { slimeAssistantAgentStore } from "./agent-store";
import {
  EAR_REST_MS,
  EAR_WAY_POLL_MS,
  EarController,
  type EarState,
  type EarTalk,
  type EarWakeWindow,
} from "./ear-controller";
import type { TalkState } from "./talk-controller";
import { WAKE_OPEN_MS } from "./wake-gate";

const SLIME_AGENT_ID = "agent-of-the-slime";

/**
 * The talk of the ear, faked the way the talk controller of P4 behaves: a press talk that starts
 * on a host, ends at a final (an order sent through the wiring's relay, or nothing), and cancels.
 */
class FakeTalk implements EarTalk {
  private listener: ((state: TalkState) => void) | null = null;
  /** Where the talk hands the order it claimed: the wiring's relay into the ear. */
  send: ((text: string, serverId: string) => void) | null = null;
  serverId = "";
  starts = 0;
  cancels = 0;
  state: TalkState = "idle";

  startTalk(input: { serverId: string; hold: false }): boolean {
    if (input.serverId.trim() === "" || this.state !== "idle") return false;
    this.starts += 1;
    this.serverId = input.serverId;
    this.state = "listening";
    this.listener?.("listening");
    return true;
  }

  getState(): TalkState {
    return this.state;
  }

  subscribe(listener: (state: TalkState) => void): () => void {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  }

  deliverFinal(text: string): boolean {
    if (this.state === "idle") return false;
    this.state = "idle";
    this.listener?.("idle");
    if (text.trim() !== "") {
      this.send?.(text, this.serverId);
    }
    return true;
  }

  cancelTalk(): void {
    if (this.state === "idle") return;
    this.cancels += 1;
    this.state = "idle";
    this.listener?.("idle");
  }

  /** The dictation confirms and hands its final transcript over, the way the wiring does. */
  finish(text: string): void {
    if (this.state === "idle") return;
    this.state = "ending";
    this.listener?.("ending");
    this.deliverFinal(text);
  }
}

interface Harness {
  ear: EarController;
  talk: FakeTalk;
  states: EarState[];
  /** What the ear sent, with the host each order was heard on. */
  sent: Array<{ text: string; serverId: string }>;
  /** The orders the spoken shortcuts saw, in order. */
  shortcuts: string[];
  /** Emits a reply of an agent, as the wire would. */
  reply: (text: string, agentId: string, serverId?: string) => void;
  setOtherDictation: (running: boolean) => void;
  window: EarWakeWindow;
  /** Fires every timer the ear scheduled, in order, after advancing the clock. */
  advance: (ms: number) => void;
}

function harness(input: { shortcutAnswer?: (order: string) => string } = {}): Harness {
  let now = 1_000;
  let otherDictation = false;
  let feed: {
    onReply: (text: string, from: { agentId: string; serverId: string }) => void;
  } | null = null;
  const states: EarState[] = [];
  const sent: Array<{ text: string; serverId: string }> = [];
  const shortcuts: string[] = [];
  const timers: Array<{ at: number; callback: () => void; cancel: () => void }> = [];
  const talk = new FakeTalk();
  const window: EarWakeWindow = {
    openUntil: 0,
    open(at) {
      this.openUntil = at + WAKE_OPEN_MS;
    },
  };
  const ear = new EarController({
    talk,
    send: (text, serverId) => {
      sent.push({ text, serverId });
    },
    applySpokenShortcut: (order) => {
      shortcuts.push(order);
      return input.shortcutAnswer ? input.shortcutAnswer(order) : order;
    },
    onState: (state) => {
      states.push(state);
    },
    now: () => now,
    otherDictationRunning: () => otherDictation,
    subscribeReplies: (replyFeed) => {
      feed = replyFeed;
      return () => {
        feed = null;
      };
    },
    window,
    setTimer: (callback, delayMs) => {
      const timer = {
        at: now + delayMs,
        callback,
        cancel: () => {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
        },
      };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      timer.cancel();
    },
  });
  // The wiring's relay: the talk the ear drives sends its claimed order back through the ear.
  talk.send = (text, serverId) => ear.deliverSpokenOrder(text, serverId);
  return {
    ear,
    talk,
    states,
    sent,
    shortcuts,
    reply: (text, agentId, serverId = "srv") => feed?.onReply(text, { agentId, serverId }),
    setOtherDictation: (running) => {
      otherDictation = running;
    },
    window,
    advance: (ms) => {
      const until = now + ms;
      for (;;) {
        const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        timers.splice(timers.indexOf(due), 1);
        now = Math.max(now, due.at);
        due.callback();
      }
      now = until;
    },
  };
}

function setSlimeAgent(): void {
  slimeAssistantAgentStore.setState({
    agent: {
      agentId: SLIME_AGENT_ID,
      serverId: "host",
      workspaceId: null,
      providerId: null,
      model: null,
      approvals: "full",
      readiness: "ready",
    },
  });
}

describe("the ear of the Slime", () => {
  it("starts a talk at once, and restarts 300 ms after each end", () => {
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    expect(app.talk.starts).toBe(1);
    expect(app.states).toEqual(["resting", "listening"]);
    // A final that wakes: the order goes out without the phrase, and the window opens.
    app.ear.filterFinal("hey slime, lance les tests");
    expect(app.sent).toEqual([{ text: "lance les tests", serverId: "srv" }]);
    expect(app.window.openUntil).toBe(1_000 + WAKE_OPEN_MS);
    expect(app.talk.state).toBe("idle");
    expect(app.states).toEqual(["resting", "listening", "resting"]);
    app.advance(EAR_REST_MS - 1);
    expect(app.talk.starts).toBe(1);
    app.advance(1);
    expect(app.talk.starts).toBe(2);
    expect(app.states).toEqual(["resting", "listening", "resting", "listening"]);
  });

  it("a final without the phrase is dropped in silence, and the ear still restarts", () => {
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    expect(app.ear.filterFinal("check the nightly run")).toBe("");
    expect(app.sent).toEqual([]);
    expect(app.shortcuts).toEqual([]);
    expect(app.talk.state).toBe("idle");
    app.advance(EAR_REST_MS);
    expect(app.talk.starts).toBe(2);
  });

  it("an empty final passes nothing and closes the talk", () => {
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    expect(app.ear.filterFinal("")).toBe("");
    expect(app.sent).toEqual([]);
    expect(app.talk.state).toBe("idle");
    app.advance(EAR_REST_MS);
    expect(app.talk.starts).toBe(2);
  });

  it("a final that belongs to no talk of the ear passes untouched", () => {
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    app.talk.cancelTalk();
    expect(app.ear.filterFinal("hey slime, lance les tests")).toBe("hey slime, lance les tests");
    expect(app.sent).toEqual([]);
    expect(app.shortcuts).toEqual([]);
  });

  it("a wake alone opens the window and sends nothing", () => {
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    expect(app.ear.filterFinal("hey slime")).toBe("");
    expect(app.sent).toEqual([]);
    expect(app.window.openUntil).toBe(1_000 + WAKE_OPEN_MS);
    expect(app.talk.state).toBe("idle");
  });

  it("a final after the window has closed is dropped, and a reply of the Slime reopens it", () => {
    setSlimeAgent();
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    app.ear.filterFinal("hey slime");
    // The window ran out: thirty seconds after the wake, to the millisecond.
    app.advance(EAR_REST_MS + WAKE_OPEN_MS);
    app.ear.filterFinal("quel est l etat");
    expect(app.sent).toEqual([]);
    // A reply of the Slime's own agent opens the window again: the question passes without the
    // phrase, whole.
    app.advance(EAR_REST_MS);
    app.reply("voici l etat des agents", SLIME_AGENT_ID);
    expect(app.ear.filterFinal("quel est l etat")).toBe("");
    expect(app.sent).toEqual([{ text: "quel est l etat", serverId: "srv" }]);
  });

  it("a reply of another session opens nothing", () => {
    setSlimeAgent();
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    app.reply("une reponse d ailleurs", "agent-of-another-session");
    expect(app.window.openUntil).toBe(0);
    expect(app.ear.filterFinal("quel est l etat")).toBe("");
    expect(app.sent).toEqual([]);
  });

  it("the spoken shortcuts run on an order that passed, and their phrase sends nothing more", () => {
    const app = harness({ shortcutAnswer: (order) => (order === "stop" ? "" : order) });
    app.ear.startEar({ serverId: "srv" });
    app.ear.filterFinal("hey slime, stop");
    expect(app.shortcuts).toEqual(["stop"]);
    expect(app.sent).toEqual([]);
    expect(app.talk.state).toBe("idle");
    app.advance(EAR_REST_MS);
    app.ear.filterFinal("hey slime, lance les tests");
    expect(app.shortcuts).toEqual(["stop", "lance les tests"]);
    expect(app.sent).toEqual([{ text: "lance les tests", serverId: "srv" }]);
  });

  it("a dropped final never reaches the spoken shortcuts", () => {
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    app.ear.filterFinal("stop");
    expect(app.shortcuts).toEqual([]);
    expect(app.sent).toEqual([]);
  });

  it("stopEar closes the ear for good: the talk is dropped and nothing restarts", () => {
    setSlimeAgent();
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    app.ear.stopEar();
    app.ear.stopEar();
    expect(app.states.at(-1)).toBe("off");
    expect(app.states.filter((state) => state === "off")).toEqual(["off"]);
    expect(app.talk.cancels).toBe(1);
    app.advance(EAR_REST_MS + EAR_WAY_POLL_MS * 3);
    expect(app.talk.starts).toBe(1);
    // The replies are no longer read, and a final passes untouched.
    app.reply("une reponse", SLIME_AGENT_ID);
    expect(app.window.openUntil).toBe(0);
    expect(app.ear.filterFinal("check the nightly run")).toBe("check the nightly run");
  });

  it("the ear gives way while a dictation runs elsewhere, and starts no talk then", () => {
    const app = harness();
    app.setOtherDictation(true);
    app.ear.startEar({ serverId: "srv" });
    expect(app.talk.starts).toBe(0);
    expect(app.states).toEqual(["resting"]);
    app.advance(EAR_WAY_POLL_MS * 2);
    expect(app.talk.starts).toBe(0);
  });

  it("the ear comes back when the other dictation is over", () => {
    const app = harness();
    app.setOtherDictation(true);
    app.ear.startEar({ serverId: "srv" });
    app.advance(EAR_WAY_POLL_MS * 2);
    expect(app.talk.starts).toBe(0);
    app.setOtherDictation(false);
    app.advance(EAR_WAY_POLL_MS);
    expect(app.talk.starts).toBe(1);
    expect(app.states.at(-1)).toBe("listening");
  });

  it("a talk in flight is dropped when the ear gives way, and comes back when the way frees", () => {
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    expect(app.talk.starts).toBe(1);
    app.setOtherDictation(true);
    app.ear.giveWay();
    expect(app.talk.cancels).toBe(1);
    expect(app.states.at(-1)).toBe("resting");
    app.advance(EAR_WAY_POLL_MS * 2);
    expect(app.talk.starts).toBe(1);
    app.setOtherDictation(false);
    app.advance(EAR_WAY_POLL_MS);
    expect(app.talk.starts).toBe(2);
  });

  it("a failed dictation stops the ear, in flight as after its end", () => {
    const app = harness();
    app.ear.startEar({ serverId: "srv" });
    app.ear.dictationFailed();
    expect(app.states.at(-1)).toBe("off");
    expect(app.talk.cancels).toBe(1);
    app.advance(EAR_REST_MS + EAR_WAY_POLL_MS * 3);
    expect(app.talk.starts).toBe(1);
    // The refusal reported after the talk closed on its own lands the same way.
    const other = harness();
    other.ear.startEar({ serverId: "srv" });
    other.talk.cancelTalk();
    expect(other.states).toEqual(["resting", "listening", "resting"]);
    other.ear.dictationFailed();
    expect(other.states.at(-1)).toBe("off");
    other.advance(EAR_REST_MS + EAR_WAY_POLL_MS);
    expect(other.talk.starts).toBe(1);
  });

  it("a start the talk refused leaves the ear waiting, not stopped", () => {
    const app = harness();
    app.talk.startTalk({ serverId: "srv", hold: false });
    app.ear.startEar({ serverId: "srv" });
    expect(app.talk.starts).toBe(1);
    expect(app.states.at(-1)).toBe("resting");
    app.setOtherDictation(false);
    app.advance(EAR_WAY_POLL_MS * 2);
    // Still refused while the foreign talk runs: the ear waits, and the wiring stops it when its
    // reason no longer stands.
    expect(app.talk.starts).toBe(1);
  });
});
