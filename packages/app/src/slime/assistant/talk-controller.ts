import type { AudioCaptureStartFailure } from "@/audio";
import type { DictationTarget } from "@/dictation";

/**
 * The controller of a talk: the microphone of the Slime driven the way its owner speaks to it.
 * A press talks until the owner has been silent for a while (the partials of the dictation tell),
 * a hold talks while it is held. What is said is an order, never a text for a field: the final
 * transcript leaves through `send`, and the dictation lives on a target of its own, without a
 * composer.
 *
 * Pure over typed dependencies: the dictation, the partials, the clock and the scheduler are
 * given, so a test drives the time by hand and answers with fakes.
 */

/** The dictation target the talk owns: no composer, no draft, an order for the Slime. */
export const SLIME_TALK_TARGET = "slime-talk";

/** The silence that ends a talk of the press mode: this long without a new partial. */
export const TALK_SILENCE_MS = 1_200;

/** What a talk is doing: nothing, hearing, or confirming what was heard. */
export type TalkState = "idle" | "listening" | "ending";

/** The handle `setTimer` gives back, which `clearTimer` takes. */
export interface TalkTimer {
  cancel(): void;
}

export interface TalkControllerDeps {
  /** Opens the dictation on the talk's target. Answers why it could not, or null. */
  startDictation(target: DictationTarget): Promise<AudioCaptureStartFailure | null>;
  /** Confirms the dictation: stops the recording and asks for the final transcript. */
  confirmDictation(target: DictationTarget): Promise<void>;
  /** Drops the dictation, whatever state it is in. */
  cancelDictation(target: DictationTarget): Promise<void>;
  /** The partials of the dictations of this window, with the id of the dictation in flight. */
  subscribePartials(listener: (text: string, dictationId: string) => void): () => void;
  /** Where the spoken order goes. Never called with a blank text. */
  send(text: string): void;
  /** Silences the reading of the Slime, so the talk is heard alone. */
  stopReading(): void;
  /** Told once at each change of the talk's state. */
  onState(state: TalkState): void;
  now(): number;
  /** Schedules a callback after `delayMs`; answers the handle `clearTimer` takes. */
  setTimer(callback: () => void, delayMs: number): TalkTimer;
  clearTimer(timer: TalkTimer): void;
}

export interface TalkStartInput {
  /** The host the dictation runs against; an empty id refuses the talk. */
  serverId: string;
  /** True for a hold, which ends at `endTalk`; false for a press, which ends on the silence. */
  hold: boolean;
}

/**
 * One talk at a time. The orders are serialized through a small queue, so a talk ended the
 * instant after it began still confirms (or cancels) the dictation it did start, and a start
 * still pending is never carried out behind a cancellation.
 */
export class TalkController {
  private readonly deps: TalkControllerDeps;
  private readonly target: DictationTarget = {
    key: SLIME_TALK_TARGET,
    sendsTo: SLIME_TALK_TARGET,
    open: null,
  };
  private state: TalkState = "idle";
  /** Guards the queued steps: a talk ended, cancelled or delivered makes the older ones stale. */
  private generation = 0;
  /** Whether the talk in flight is a hold. */
  private hold = false;
  /** Whether a word was already heard in the talk in flight. */
  private sawWord = false;
  /** When the last word-carrying partial was heard, as `now()` reads the time. */
  private lastWordAt = 0;
  private silenceTimer: TalkTimer | null = null;
  private tail: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(state: TalkState) => void>();
  private readonly unsubscribe: () => void;

  constructor(deps: TalkControllerDeps) {
    this.deps = deps;
    this.unsubscribe = deps.subscribePartials((text, dictationId) =>
      this.onPartial(text, dictationId),
    );
  }

  getState = (): TalkState => this.state;

  subscribe = (listener: (state: TalkState) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Starts a talk on the talk's own target. False when a talk already runs (it is never
   * replaced: the one who started it ends it) or when there is no host to dictate to. The look
   * of listening follows the dictation the store opens, as it does for the composer's.
   */
  startTalk(input: TalkStartInput): boolean {
    if (input.serverId.trim() === "") return false;
    if (this.state !== "idle") return false;
    const generation = ++this.generation;
    this.hold = input.hold;
    this.sawWord = false;
    this.lastWordAt = 0;
    this.setState("listening");
    this.deps.stopReading();
    this.enqueue(async () => {
      if (generation !== this.generation) return;
      const failure = await this.deps.startDictation(this.target);
      if (generation !== this.generation) return;
      if (failure !== null && this.state !== "idle") {
        // The microphone never opened (refused, or another dictation holds it): the talk is
        // over before it began, whatever the owner made of it meanwhile.
        this.forgetDictation();
        this.setState("idle");
      }
    });
    return true;
  }

  /** Ends the talk in flight at once, the way a hold released does. Nothing when there is none. */
  endTalk(): void {
    if (this.state !== "listening") return;
    this.confirmActive();
  }

  /**
   * A talk begun as a hold and released within the length of a tap carries on in the press
   * mode: the silence ends it. Words heard during the hold count for that silence.
   */
  switchToPress(): void {
    if (this.state !== "listening" || !this.hold) return;
    this.hold = false;
    if (!this.sawWord) return;
    const silence = TALK_SILENCE_MS - (this.deps.now() - this.lastWordAt);
    if (silence <= 0) {
      // The last word is older than the silence allows: the talk ends at once.
      this.confirmActive();
      return;
    }
    this.armSilence(silence);
  }

  /** Cancels the talk and forgets it: nothing is confirmed, nothing is sent. */
  cancelTalk(): void {
    if (this.state === "idle") return;
    const generation = ++this.generation;
    this.clearSilenceTimer();
    this.forgetDictation();
    this.setState("idle");
    this.enqueue(async () => {
      if (generation !== this.generation) return;
      await this.deps.cancelDictation(this.target);
    });
  }

  /**
   * The final transcript of the talk's dictation, handed over by the filter the wiring
   * registered: the spoken shortcuts ran first, so what arrives here is the order left after
   * their phrases came off. True when the final belonged to the talk in flight and was taken,
   * so the caller delivers nothing else (no draft, no composer); false when no talk runs and
   * the final belongs to some other dictation.
   */
  deliverFinal(text: string): boolean {
    if (this.state === "idle") return false;
    this.generation += 1;
    this.clearSilenceTimer();
    this.forgetDictation();
    this.setState("idle");
    if (text.trim() !== "") {
      this.deps.send(text);
    }
    return true;
  }

  /**
   * The talk's dictation ended without a final transcript: it heard nothing, or it failed.
   * The talk is over, nothing is sent. A final that comes later belongs to no talk.
   */
  dictationEndedWithoutFinal(): void {
    if (this.state === "idle") return;
    this.generation += 1;
    this.clearSilenceTimer();
    this.forgetDictation();
    this.setState("idle");
  }

  dispose(): void {
    this.generation += 1;
    this.clearSilenceTimer();
    this.unsubscribe();
    this.listeners.clear();
  }

  private onPartial(text: string, _dictationId: string): void {
    if (this.state !== "listening") return;
    // A partial without a word carries no voice: it neither starts the silence nor pushes it.
    if (text.trim() === "") return;
    this.sawWord = true;
    this.lastWordAt = this.deps.now();
    if (this.hold) return;
    this.armSilence();
  }

  private armSilence(delayMs: number = TALK_SILENCE_MS): void {
    this.clearSilenceTimer();
    this.silenceTimer = this.deps.setTimer(() => {
      this.silenceTimer = null;
      this.confirmActive();
    }, delayMs);
  }

  /** Confirms the talk in flight: the state waits on `ending` until the final transcript comes. */
  private confirmActive(): void {
    if (this.state !== "listening") return;
    const generation = this.generation;
    this.clearSilenceTimer();
    this.setState("ending");
    this.enqueue(async () => {
      if (generation !== this.generation) return;
      await this.deps.confirmDictation(this.target);
    });
  }

  private forgetDictation(): void {
    this.hold = false;
    this.sawWord = false;
    this.lastWordAt = 0;
  }

  private clearSilenceTimer(): void {
    if (this.silenceTimer !== null) {
      this.deps.clearTimer(this.silenceTimer);
      this.silenceTimer = null;
    }
  }

  private setState(next: TalkState): void {
    if (this.state === next) return;
    this.state = next;
    this.deps.onState(next);
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  private enqueue(step: () => Promise<void>): void {
    const next = this.tail.then(step).catch((error: unknown) => {
      // A step that fails leaves the queue alive, so the next order still runs.
      console.error("[slime-talk] a step of the talk failed", error);
    });
    this.tail = next;
  }
}
