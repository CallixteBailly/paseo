import { useEffect, useMemo, useRef, useState } from "react";
import {
  AVATAR_CLOCK,
  AVATAR_FIDGET_MOODS,
  avatarReaction,
  eventClipOf,
  fidgetClip,
  type AvatarId,
} from "@getpaseo/protocol/slime/chibis";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";

/**
 * The life of a figure left to itself, on a clock the caller injects so a test drives it: a blink
 * every 3.5 to 6 s, a gesture played alone every 14 to 30 s in the moods that last, and the
 * reaction a change of mood asks for at once. Nothing here waits by itself: the owner of the life
 * asks at each moment `dueAt()` names. Under Reduce Motion none of this runs.
 */

export interface ChibiLifeDeps {
  avatar: AvatarId;
  /** Drawn between 0 and 1, for the spread of the blinks and of the gestures. */
  random: () => number;
}

/** What the life answers with at one moment. */
export interface ChibiLifeEvent {
  /** A blink begins now. */
  readonly blink: boolean;
  /** A gesture played alone begins now, when one is due. */
  readonly fidget?: { readonly clip: string; readonly startedAt: number };
}

/** What the figure is doing over its mood: the blink in flight and the gesture in flight. */
export interface ChibiLifeState {
  readonly blinkAt: number | null;
  readonly gesture: { readonly clip: string; readonly startedAt: number } | null;
}

export class ChibiLife {
  private mood: SlimeMood | null = null;
  private nextBlinkAt = Number.NEGATIVE_INFINITY;
  private nextFidgetAt = Number.NEGATIVE_INFINITY;
  private lastFidget: string | null = null;
  private reduceMotion = false;
  private readonly deps: ChibiLifeDeps;

  constructor(deps: ChibiLifeDeps) {
    this.deps = deps;
  }

  /**
   * Tells the life the mood now is `mood`, at `at`. A change of mood that answers an event comes
   * back as the reaction to play now; nothing when none is due or motion is reduced.
   */
  onMood(
    mood: SlimeMood,
    at: number,
    reduced = this.reduceMotion,
  ): { clip: string; startedAt: number } | null {
    const previous = this.mood;
    this.mood = mood;
    this.reduceMotion = reduced;
    if (reduced) return null;
    const event = previous === null ? null : avatarReaction(previous, mood);
    if (event === null) return null;
    return { clip: eventClipOf(this.deps.avatar, event), startedAt: at };
  }

  /** The moment the owner of the life must ask again, or null while nothing is scheduled. */
  dueAt(): number | null {
    if (this.reduceMotion) return null;
    if (!Number.isFinite(this.nextBlinkAt) && !Number.isFinite(this.nextFidgetAt)) return null;
    if (!Number.isFinite(this.nextFidgetAt)) return this.nextBlinkAt;
    if (!Number.isFinite(this.nextBlinkAt)) return this.nextFidgetAt;
    return Math.min(this.nextBlinkAt, this.nextFidgetAt);
  }

  /** Arms the clock: the first blink and, in a mood that lasts, the first lone gesture. What is
   * planned already stays planned, so the owner may call it at every change of mood and after a
   * mood without fidget, and the lone gesture waits its full 14 to 30 s window. */
  arm(at: number, mood: SlimeMood, reduced = this.reduceMotion): void {
    this.mood = mood;
    this.reduceMotion = reduced;
    if (reduced) return;
    if (!Number.isFinite(this.nextBlinkAt)) this.planBlink(at);
    if (!Number.isFinite(this.nextFidgetAt) && AVATAR_FIDGET_MOODS.includes(mood))
      this.planFidget(at);
  }

  /** Asks the life what happens at `at`: the due blink, the due gesture, or null. */
  poll(at: number): ChibiLifeEvent | null {
    if (this.mood === null || this.reduceMotion) return null;
    let event: ChibiLifeEvent | null = null;
    if (at >= this.nextBlinkAt) {
      this.planBlink(at);
      event = { blink: true };
    }
    if (
      AVATAR_FIDGET_MOODS.includes(this.mood) &&
      Number.isFinite(this.nextFidgetAt) &&
      at >= this.nextFidgetAt
    ) {
      const clip = fidgetClip(this.deps.avatar, this.mood, this.lastFidget, this.deps.random);
      this.planFidget(at);
      if (clip !== null) {
        this.lastFidget = clip;
        event = { blink: event?.blink ?? false, fidget: { clip, startedAt: at } };
      }
    }
    return event;
  }

  private planBlink(at: number): void {
    this.nextBlinkAt =
      at +
      AVATAR_CLOCK.blinkSoonestMs +
      Math.floor(this.deps.random() * AVATAR_CLOCK.blinkSpreadMs);
  }

  private planFidget(at: number): void {
    this.nextFidgetAt =
      at + AVATAR_CLOCK.idleSoonestMs + Math.floor(this.deps.random() * AVATAR_CLOCK.idleSpreadMs);
  }
}

/**
 * Runs a life against the wall clock and keeps what the figure must show: the blink in flight and
 * the gesture in flight, reactions of a change of mood included. A gesture of the body replaces
 * the one before it; under Reduce Motion the life stays asleep.
 */
export function useChibiLife(
  mood: SlimeMood,
  avatar: AvatarId,
  reduceMotion: boolean,
): ChibiLifeState {
  const life = useMemo(() => new ChibiLife({ avatar, random: Math.random }), [avatar]);
  const [state, setState] = useState<ChibiLifeState>({ blinkAt: null, gesture: null });
  const previous = useRef<SlimeMood | null>(null);

  // A change of mood plays its reaction at once, and every pass arms the life again: arm plans
  // only what is unplanned, so a figure that changed avatar (a new life) or came back from a mood
  // without fidget gets its blinks and its lone gestures back.
  useEffect(() => {
    const at = Date.now();
    const was = previous.current;
    previous.current = mood;
    const reaction = was === null ? null : life.onMood(mood, at, reduceMotion);
    life.arm(at, mood, reduceMotion);
    if (reaction !== null) {
      setState({ blinkAt: null, gesture: reaction });
    }
  }, [life, mood, reduceMotion]);

  // The clock: at each due moment, a blink or a lone gesture.
  useEffect(() => {
    if (reduceMotion) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (): void => {
      const due = life.dueAt();
      if (due === null) return;
      const wait = Math.max(16, due - Date.now());
      timer = setTimeout(() => {
        const event = life.poll(Date.now());
        if (event !== null) {
          setState((current) => ({
            blinkAt: event.blink ? Date.now() : current.blinkAt,
            gesture: event.fidget ?? current.gesture,
          }));
        }
        schedule();
      }, wait);
    };
    schedule();
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [life, reduceMotion]);

  return state;
}
