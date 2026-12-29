import type { AudioCaptureStartFailure } from "@/audio";
import type { DictationTarget } from "@/dictation";

/**
 * The controller of a talk: the microphone of the Slime driven the way its owner speaks to it.
 * A press talks until the owner has been silent for a while, a hold talks while it is held. What
 * is said is an order, never a text for a field: the final transcript leaves through `send`, and
 * the dictation lives on a target of its own, without a composer.
 *
 * The silence is watched through two signals of a word, because not every engine streams. The
 * partials of the wire come first where the engine streams them; the level of the talk's own
 * microphone counts as a word too, so an engine that only commits whole segments still ends a
 * press on the silence. Two nets hold whatever the signals do, and both begin when the dictation
 * opens, not at the press (a first press waits on the permission prompt): a talk never outlives
 * its cap (thirty seconds for a press, five minutes for a hold), and a press that heard nothing
 * at all for five seconds is confirmed all the same, so a quiet voice the level missed is what
 * the engine makes of it, and real silence ends on the daemon's empty answer. A hold knows the
 * cap alone: it ends at its release, whatever it heard.
 *
 * Pure over typed dependencies: the dictation, the partials, the level, the clock and the
 * scheduler are given, so a test drives the time by hand and answers with fakes.
 */

/** The dictation target the talk owns: no composer, no draft, an order for the Slime. */
export const SLIME_TALK_TARGET = "slime-talk";

/** The silence that ends a talk of the press mode: this long without a word. */
export const TALK_SILENCE_MS = 1_200;

/**
 * The level above which the microphone counts as hearing a word. The dictation store publishes
 * the level as the RMS of the microphone, doubled and clamped to 0..1 (`audio-source.web.ts`);
 * 0.12 is about -24 dBFS RMS. It was not measured on a microphone: a quiet voice or a low-gain
 * headset can sit under it and still be transcribed (the daemon cuts in near -41 dBFS peak).
 * The quiet net answers for that gap: it confirms what was heard, so nothing said is lost.
 */
export const TALK_VOLUME_THRESHOLD = 0.12;

/** A press never outlives this, whatever it heard. */
export const TALK_PRESS_MAX_MS = 30_000;

/**
 * A hold never outlives this, whatever it heard: longer than a press, because a held order can
 * be spoken at length while the button stays down. It still closes a hold whose release was
 * lost to a change of focus.
 */
export const TALK_HOLD_MAX_MS = 300_000;

/**
 * A press that heard nothing at all for this long is confirmed all the same: what the engine
 * makes of the quiet is the order, and real silence ends on its empty answer.
 */
export const TALK_QUIET_CONFIRM_MS = 5_000;

/** What a talk is doing: nothing, hearing, or confirming what was heard. */
export type TalkState = "idle" | "listening" | "ending";

/** The handle `setTimer` gives back, which `clearTimer` takes. */
export interface TalkTimer {
  cancel(): void;
}

export interface TalkControllerDeps {
  /** Opens the dictation on the talk's target at this host. Answers why it could not, or null. */
  startDictation(
    target: DictationTarget,
    serverId: string,
  ): Promise<AudioCaptureStartFailure | null>;
  /** Confirms the dictation: stops the recording and asks for the final transcript. */
  confirmDictation(target: DictationTarget): Promise<void>;
  /** Drops the dictation, whatever state it is in. */
  cancelDictation(target: DictationTarget): Promise<void>;
  /** The partials of the dictations of this window, with the id of the dictation in flight. */
  subscribePartials(listener: (text: string, dictationId: string) => void): () => void;
  /** The level of the talk's own microphone, as the dictation store publishes it. */
  subscribeVolume(listener: (volume: number) => void): () => void;
  /** Where the spoken order goes, with the host it was heard on. Never a blank text. */
  send(text: string, serverId: string): void;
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
  /** The host the dictation runs against, carried to the dictation and to the order. */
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
  /** The host the talk in flight was started on, carried to the dictation and to the order. */
  private serverId = "";
  /** Whether the talk in flight is a hold. */
  private hold = false;
  /** Whether a word was already heard in the talk in flight, by a partial or by the level. */
  private sawWord = false;
  /** When the last word was heard, as `now()` reads the time. */
  private lastWordAt = 0;
  /** The dictation whose partials count: the first one heard while this talk listens. */
  private dictationId: string | null = null;
  private silenceTimer: TalkTimer | null = null;
  private pressCapTimer: TalkTimer | null = null;
  private quietTimer: TalkTimer | null = null;
  private tail: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(state: TalkState) => void>();
  private readonly unsubscribePartials: () => void;
  private readonly unsubscribeVolume: () => void;

  constructor(deps: TalkControllerDeps) {
    this.deps = deps;
    this.unsubscribePartials = deps.subscribePartials((text, dictationId) =>
      this.onPartial(text, dictationId),
    );
    this.unsubscribeVolume = deps.subscribeVolume((volume) => this.onVolume(volume));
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
    this.serverId = input.serverId;
    this.hold = input.hold;
    this.sawWord = false;
    this.lastWordAt = 0;
    this.dictationId = null;
    this.setState("listening");
    this.deps.stopReading();
    this.enqueue(async () => {
      if (generation !== this.generation) return;
      const failure = await this.deps.startDictation(this.target, input.serverId);
      if (generation !== this.generation) return;
      if (failure !== null && this.state !== "idle") {
        // The microphone never opened (refused, or another dictation holds it): the talk is
        // over before it began, whatever the owner made of it meanwhile. Its timers go too.
        this.clearTimers();
        this.forgetDictation();
        this.setState("idle");
        return;
      }
      // The nets begin when the dictation opens, not at the press: a first press waits on the
      // permission prompt, and the seconds it takes are not seconds of the talk. Each mode has
      // its own cap; the quiet net is the press mode's own.
      if (this.state === "listening") {
        this.armPressCap(this.hold ? TALK_HOLD_MAX_MS : TALK_PRESS_MAX_MS);
        if (!this.hold) {
          this.armQuietConfirm();
        }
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
   * mode: the silence ends it, and the press's own net begins here. Words heard during the
   * hold count for that silence.
   */
  switchToPress(): void {
    if (this.state !== "listening" || !this.hold) return;
    this.hold = false;
    this.armPressCap();
    if (!this.sawWord) {
      this.armQuietConfirm();
      return;
    }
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
    this.cancelActive();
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
    const serverId = this.serverId;
    this.generation += 1;
    this.clearTimers();
    this.forgetDictation();
    this.setState("idle");
    if (text.trim() !== "") {
      this.deps.send(text, serverId);
    }
    return true;
  }

  /**
   * The talk's dictation ended without a final transcript: it heard nothing, it failed, or the
   * microphone was interrupted. The talk is over, nothing is sent. A final that comes later
   * belongs to no talk.
   */
  dictationEndedWithoutFinal(): void {
    if (this.state === "idle") return;
    this.generation += 1;
    this.clearTimers();
    this.forgetDictation();
    this.setState("idle");
  }

  dispose(): void {
    this.generation += 1;
    this.clearTimers();
    this.unsubscribePartials();
    this.unsubscribeVolume();
    this.listeners.clear();
  }

  private onPartial(text: string, dictationId: string): void {
    if (this.state !== "listening") return;
    // A partial without a word carries no voice: it neither starts the silence nor pushes it.
    if (text.trim() === "") return;
    // Only the partials of the dictation this talk opened count: a late stream of the talk
    // before it, or a foreign one, never ends this talk.
    if (this.dictationId === null) {
      this.dictationId = dictationId;
    } else if (dictationId !== this.dictationId) {
      return;
    }
    this.onWord();
  }

  private onVolume(volume: number): void {
    if (this.state !== "listening") return;
    // The level speaks for an engine that streams no partials: above the threshold it is a
    // word, the same activity the voice mode of this app treats as speech.
    if (volume < TALK_VOLUME_THRESHOLD) return;
    this.onWord();
  }

  /** A word was heard, by a partial or by the level of the microphone. */
  private onWord(): void {
    if (this.state !== "listening") return;
    this.clearQuietTimer();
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

  /**
   * A talk never outlives its cap: whatever it heard, it is confirmed when the cap is reached.
   * The cap of the press mode is the short one; a hold re-arms it at its release (a tap's talk
   * is a press of its own).
   */
  private armPressCap(delayMs: number = TALK_PRESS_MAX_MS): void {
    this.clearPressCapTimer();
    this.pressCapTimer = this.deps.setTimer(() => {
      this.pressCapTimer = null;
      this.confirmActive();
    }, delayMs);
  }

  /**
   * A press that heard nothing at all for this long is confirmed all the same: the engine makes
   * what it can of the quiet, and real silence ends on its empty answer.
   */
  private armQuietConfirm(): void {
    this.clearQuietTimer();
    this.quietTimer = this.deps.setTimer(() => {
      this.quietTimer = null;
      this.confirmActive();
    }, TALK_QUIET_CONFIRM_MS);
  }

  /** Confirms the talk in flight: the state waits on `ending` until the final transcript comes. */
  private confirmActive(): void {
    if (this.state !== "listening") return;
    const generation = this.generation;
    this.clearTimers();
    this.setState("ending");
    this.enqueue(async () => {
      if (generation !== this.generation) return;
      await this.deps.confirmDictation(this.target);
    });
  }

  private cancelActive(): void {
    const generation = ++this.generation;
    this.clearTimers();
    this.forgetDictation();
    this.setState("idle");
    this.enqueue(async () => {
      if (generation !== this.generation) return;
      await this.deps.cancelDictation(this.target);
    });
  }

  private forgetDictation(): void {
    this.hold = false;
    this.sawWord = false;
    this.lastWordAt = 0;
    this.dictationId = null;
  }

  private clearSilenceTimer(): void {
    if (this.silenceTimer !== null) {
      this.deps.clearTimer(this.silenceTimer);
      this.silenceTimer = null;
    }
  }

  private clearPressCapTimer(): void {
    if (this.pressCapTimer !== null) {
      this.deps.clearTimer(this.pressCapTimer);
      this.pressCapTimer = null;
    }
  }

  private clearQuietTimer(): void {
    if (this.quietTimer !== null) {
      this.deps.clearTimer(this.quietTimer);
      this.quietTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearSilenceTimer();
    this.clearPressCapTimer();
    this.clearQuietTimer();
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
