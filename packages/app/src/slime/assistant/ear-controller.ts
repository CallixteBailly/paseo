import type { AssistantReplyFeed, AssistantReplyOrigin } from "../slime-transcripts";
import { isSlimeAssistantAgent } from "./agent-store";
import type { TalkState } from "./talk-controller";
import { wakeGate } from "./wake-gate";

/**
 * The ear of the Slime: the microphone that stays open behind the switch of the wake word. The
 * ear drives a talk of the talk controller in the press mode, on a target of its own
 * (`SLIME_EAR_TARGET`), and keeps it going: when a talk ends, a final or nothing heard, the ear
 * rests a moment and starts one again, for as long as it runs. Each final of the ear goes
 * through the gate of the wake word; an order that passes goes on, one that does not is dropped
 * in silence, and the window the wake or a reply of the Slime opened lets the next question pass
 * without the phrase.
 *
 * The ear gives way: while a dictation runs elsewhere (a composer, the talk button, the shortcut
 * of the whole machine) it holds no talk and waits for the way to free, and it comes back when
 * the other dictation is over. The wiring calls `startEar` and `stopEar` for its own reasons (the
 * switch, the companion shown, a host connected); the ear watches the way itself.
 *
 * Pure over typed dependencies: the talk, the orders, the spoken shortcuts, the replies, the
 * window and the clock are given, so a test drives the time by hand and answers with fakes.
 */

/** The dictation target the ear owns: no composer, no draft, the microphone of the wake word. */
export const SLIME_EAR_TARGET = "slime-ear";

/** The rest between two talks of the ear, so the microphone is let go between two sentences. */
export const EAR_REST_MS = 300;

/** How often the ear looks again for a free way while a dictation runs elsewhere. */
export const EAR_WAY_POLL_MS = 1_000;

/** What the ear is doing: nothing, a talk of its own in flight, or waiting between two talks. */
export type EarState = "off" | "listening" | "resting";

/** The handle `setTimer` gives back, which `clearTimer` takes. */
export interface EarTimer {
  cancel(): void;
}

/**
 * The talk the ear drives, as the talk controller of P4 answers. The ear starts it in the press
 * mode only and takes its finals through `deliverFinal`; the dictation itself, its target and
 * its nets stay the controller's.
 */
export interface EarTalk {
  /** True when the press talk was started; false when one already runs or no host stands. */
  startTalk(input: { serverId: string; hold: false }): boolean;
  getState(): TalkState;
  subscribe(listener: (state: TalkState) => void): () => void;
  /** Claims the final transcript of the ear's dictation and sends what is left of it. */
  deliverFinal(text: string): boolean;
  /** Drops the talk in flight, whatever state it is in. */
  cancelTalk(): void;
}

/** The window the wake and the replies of the Slime open, read by the gate of the wake word. */
export interface EarWakeWindow {
  /** Until this moment an order passes without the phrase, as `now` of the deps reads the time. */
  openUntil: number;
  /** Opens the window for `WAKE_OPEN_MS` from `at`. */
  open(at: number): void;
}

export interface EarControllerDeps {
  /** The talk of the ear, driven in the press mode only. */
  talk: EarTalk;
  /** Where a passed order goes, with the host it was heard on. */
  send(order: string, serverId: string): void;
  /**
   * Runs the spoken shortcuts of an order that passed the gate (the runner of P4), and answers
   * what is left of it once their phrases came off. Never called on an order the gate dropped.
   */
  applySpokenShortcut(order: string): string;
  /** Told once at each change of the ear's state. */
  onState(state: EarState): void;
  now(): number;
  /** True while a dictation runs on a target that is not the ear's. */
  otherDictationRunning(): boolean;
  /** The replies of the agents; a reply of the Slime's own opens the window. */
  subscribeReplies(feed: AssistantReplyFeed): () => void;
  /** The window the wake and the replies open. */
  window: EarWakeWindow;
  /** Schedules a callback after `delayMs`; answers the handle `clearTimer` takes. */
  setTimer(callback: () => void, delayMs: number): EarTimer;
  clearTimer(timer: EarTimer): void;
}

export class EarController {
  private readonly deps: EarControllerDeps;
  private state: EarState = "off";
  /** The host the talks of the ear run against, as `startEar` carried it. */
  private serverId = "";
  /** The one timer the ear holds: the rest before a restart, or the wait for a free way. */
  private timer: EarTimer | null = null;
  private unsubscribeReplies: (() => void) | null = null;
  private readonly unsubscribeTalk: () => void;

  constructor(deps: EarControllerDeps) {
    this.deps = deps;
    this.unsubscribeTalk = deps.talk.subscribe((state) => this.onTalkState(state));
  }

  /**
   * Opens the ear on this host: a talk starts at once, unless a dictation runs elsewhere, and
   * the replies of the Slime are read from here on. Nothing when the ear already runs.
   */
  startEar(input: { serverId: string }): void {
    if (this.state !== "off") return;
    this.serverId = input.serverId;
    this.unsubscribeReplies = this.deps.subscribeReplies({ onReply: this.onReply });
    this.setState("resting");
    this.beginTalk();
  }

  /** Closes the ear for good: the talk in flight is dropped, nothing restarts until it opens again. */
  stopEar(): void {
    if (this.state === "off") return;
    this.shutdown();
  }

  /**
   * Lets the microphone go at once for a dictation that asked for it and could not take it (the
   * store refused its start while a talk of the ear held it): the talk in flight is dropped and
   * the ear waits for the way to free, then starts again on its own.
   */
  giveWay(): void {
    if (this.state === "off") return;
    if (this.deps.talk.getState() !== "idle") {
      this.deps.talk.cancelTalk();
    }
    this.setState("resting");
    this.armWayPoll();
  }

  /**
   * The dictation of the ear failed: the microphone was refused at its start, or the capture
   * broke. The ear stops and stays stopped, so it never hammers a microphone that says no; the
   * wiring opens it again the next time the companion shows.
   */
  dictationFailed(): void {
    if (this.state === "off") return;
    this.shutdown();
  }

  /**
   * The filter the wiring registers ahead of the others: the finals of the ear's dictation pass
   * through the gate here. The text of a dictation that is not the ear's comes back untouched.
   * A final that does not pass is dropped in silence, and the talk still closes on it, so the
   * ear rests and starts again; nothing is queued, nothing is shown.
   */
  filterFinal(text: string): string {
    if (this.state === "off") return text;
    if (this.deps.talk.getState() === "idle") return text;
    const gate = wakeGate(text, {
      openUntil: this.deps.window.openUntil,
      now: this.deps.now(),
    });
    if (gate.woke) {
      this.deps.window.open(this.deps.now());
    }
    if (!gate.pass || gate.order === null) {
      // An empty final passes nothing: the talk is closed on it and the ear rests.
      this.deps.talk.deliverFinal("");
      return "";
    }
    // The spoken shortcuts run first, now that the gate passed; what is left of the order is the
    // final of the ear's talk, which closes the talk and sends it.
    const remainder = this.deps.applySpokenShortcut(gate.order);
    this.deps.talk.deliverFinal(remainder);
    return "";
  }

  /**
   * Where the talk of the ear hands the order it claimed: the last hop of a passed order, on the
   * host it was heard on.
   */
  deliverSpokenOrder(text: string, serverId: string): void {
    this.deps.send(text, serverId);
  }

  private beginTalk(): void {
    if (this.state !== "resting") return;
    if (this.deps.otherDictationRunning()) {
      this.armWayPoll();
      return;
    }
    const started = this.deps.talk.startTalk({ serverId: this.serverId, hold: false });
    if (!started) {
      // The talk was refused (no host left, or one already runs on the ear's talk): the ear
      // waits on the rhythm of the way, and the wiring stops it when its reason no longer stands.
      this.armWayPoll();
      return;
    }
  }

  private onTalkState(state: TalkState): void {
    if (this.state === "off") return;
    if (state === "idle") {
      // The talk ended, a final or nothing heard: the ear rests and starts again.
      this.setState("resting");
      this.clearTimer();
      this.timer = this.deps.setTimer(() => {
        this.timer = null;
        this.beginTalk();
      }, EAR_REST_MS);
      return;
    }
    this.setState("listening");
  }

  private onReply = (_text: string, from: AssistantReplyOrigin): void => {
    if (this.state === "off") return;
    if (!isSlimeAssistantAgent(from.agentId)) return;
    // A reply of the Slime opens the window: the next question may be said without the phrase.
    this.deps.window.open(this.deps.now());
  };

  private armWayPoll(): void {
    this.clearTimer();
    this.timer = this.deps.setTimer(() => {
      this.timer = null;
      this.beginTalk();
    }, EAR_WAY_POLL_MS);
  }

  private shutdown(): void {
    this.clearTimer();
    this.setState("off");
    this.unsubscribeReplies?.();
    this.unsubscribeReplies = null;
    if (this.deps.talk.getState() !== "idle") {
      this.deps.talk.cancelTalk();
    }
  }

  private setState(next: EarState): void {
    if (this.state === next) return;
    this.state = next;
    this.deps.onState(next);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.deps.clearTimer(this.timer);
      this.timer = null;
    }
  }
}
