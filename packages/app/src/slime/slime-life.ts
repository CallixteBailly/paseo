import {
  AVATAR_SAY_EVENT_LEAST_MS,
  AVATAR_SAY_SLEEP_EVERY,
  AVATAR_SAY_SOONEST_MS,
  AVATAR_SAY_SPREAD_MS,
  avatarPhrase,
  avatarSaySeconds,
  type AvatarOccasion,
  type AvatarPhraseLanguage,
} from "@getpaseo/protocol/slime/phrases";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";

/**
 * The phrase life of the Slime (spec 4.2), on an injected clock: one phrase at each change of
 * mood, ten seconds apart at least; one every 26 to 56 seconds otherwise; one in four at standby;
 * a phrase stays for `1.6 + 0.055 x length` seconds, from 2.2 to 5. A mood change always follows
 * the previous phrase. Pure: nothing here waits by itself, the widget asks at each due date.
 */

/** What the life says at one moment: a phrase and when it must leave, on the injected clock. */
export interface SlimeLifePhrase {
  text: string;
  /** The moment the phrase was shown, in milliseconds. */
  shownAt: number;
  /** The moment the phrase must leave, in milliseconds. */
  until: number;
}

/** What keeps the Slime quiet: the quick view open, the pointer resting on it, a reply being read. */
export interface SlimeLifeGates {
  /** The quick view is open: nothing is said at all. */
  quickView?: boolean;
  /** The pointer rests on the figure: only a phrase that answers an event is allowed. */
  pointerRests?: boolean;
  /** A reply is being read aloud: nothing is said at all. */
  replyReading?: boolean;
}

interface PendingPhrase {
  occasion: AvatarOccasion;
  at: number;
}

interface SlimeLifeDeps {
  lang: AvatarPhraseLanguage;
  /** Drawn between 0 and 1, for the ambient spread and the one in four at standby. */
  random: () => number;
}

export class SlimePhraseLife {
  private mood: SlimeMood | null = null;
  private tick = 0;
  /** How many ambient windows fired, spoken or not: the one-in-four at standby counts them. */
  private windowTick = 0;
  private lastPhraseAt: number | null = null;
  private pending: PendingPhrase | null = null;
  private nextAmbientAt = Number.NEGATIVE_INFINITY;
  private shown: SlimeLifePhrase | null = null;
  /** What keeps the Slime quiet, read at each ask: the gates change while the life runs. */
  private readGates: () => SlimeLifeGates = () => ({});
  private readonly deps: SlimeLifeDeps;

  constructor(deps: SlimeLifeDeps) {
    this.deps = deps;
  }

  /** Tells the life what keeps it quiet: read again at each ask, so the gates may change under it. */
  setGates(readGates: () => SlimeLifeGates): void {
    this.readGates = readGates;
  }

  /** The phrase being shown, or null. */
  current(): SlimeLifePhrase | null {
    return this.shown;
  }

  /** The next moment the widget must ask `at`, or null while nothing is scheduled. */
  dueAt(): number | null {
    const pendingAt = this.pending?.at ?? null;
    if (pendingAt === null) return this.nextAmbientAt;
    return Math.min(pendingAt, this.nextAmbientAt);
  }

  /**
   * Tells the life the mood now is `mood`, at `at`. A change of mood asks for a phrase, never
   * sooner than ten seconds after the previous one: the mood change follows what was said.
   */
  onMood(mood: SlimeMood, at: number): void {
    if (this.mood === mood) return;
    const previous = this.mood;
    this.mood = mood;
    const occasion = occasionOfMoodChange(previous, mood);
    if (occasion === null) return;
    const floor = (this.lastPhraseAt ?? Number.NEGATIVE_INFINITY) + AVATAR_SAY_EVENT_LEAST_MS;
    this.pending = { occasion, at: Math.max(at, floor) };
  }

  /**
   * Asks the life what it says at `at`: the due phrase, an ambient one, or null. Call it again at
   * the moment `dueAt()` gave, and to take a shown phrase down once `until` has passed.
   */
  at(at: number): SlimeLifePhrase | null {
    if (this.shown && at >= this.shown.until) {
      this.shown = null;
    }
    const gates = this.readGates();
    const pending = this.pending;
    if (pending && at >= pending.at) {
      // The quick view open or a reply being read keeps even a phrase that answers a mood quiet:
      // the waiting phrase is kept and said when the gate opens.
      if (gates.quickView || gates.replyReading) {
        return this.shown;
      }
      this.pending = null;
      return this.say(pending.occasion, at);
    }
    if (at >= this.nextAmbientAt && this.pending === null && this.mood !== null) {
      this.windowTick += 1;
      this.planAmbient(at);
      // Nothing while the quick view is open, while a reply is read, or while the pointer rests on
      // the figure: the window moves on, a phrase will come at a later one.
      if (gates.quickView || gates.replyReading || gates.pointerRests) {
        return this.shown;
      }
      const occasion = this.ambientOccasion();
      if (occasion !== null) {
        return this.say(occasion, at);
      }
    }
    return this.shown;
  }

  private ambientOccasion(): AvatarOccasion | null {
    if (this.mood === null || this.mood === "speaking") return null;
    if (this.mood === "standby") {
      // One phrase in four at standby: it dozes, it does not chatter.
      if (this.windowTick % AVATAR_SAY_SLEEP_EVERY !== 0) return null;
      return "standby";
    }
    return this.mood;
  }

  private planAmbient(at: number): void {
    this.nextAmbientAt =
      at + AVATAR_SAY_SOONEST_MS + Math.floor(this.deps.random() * AVATAR_SAY_SPREAD_MS);
  }

  private say(occasion: AvatarOccasion, at: number): SlimeLifePhrase {
    const text = avatarPhrase(occasion, this.deps.lang, this.tick);
    this.tick += 1;
    this.lastPhraseAt = at;
    this.planAmbient(at);
    const seconds = avatarSaySeconds(text);
    this.shown = { text, shownAt: at, until: at + Math.round(seconds * 1000) };
    return this.shown;
  }
}

/** While a gate holds a phrase whose moment has passed, the life keeps it for later: the widget
 * asks again no sooner than this, instead of waking at every frame. */
export const SLIME_HELD_STEP_MS = 1000;

/** How long the widget waits before it asks the life again, or null while nothing is scheduled:
 * the nearer of the moment `dueAt()` names and the moment the shown phrase leaves. While a gate
 * holds a phrase whose moment has passed, the life keeps it and the step is a second long, so a
 * waiting phrase does not poll the widget. */
export function slimeWakeInMs(
  dueAt: number | null,
  shownUntil: number | null,
  held: boolean,
  now: number,
): number | null {
  let next: number | null = dueAt;
  if (next === null) {
    next = shownUntil;
  } else if (shownUntil !== null && shownUntil < next) {
    next = shownUntil;
  }
  if (next === null || !Number.isFinite(next)) return null;
  const wait = next - now;
  if (held && wait <= 0) return SLIME_HELD_STEP_MS;
  return Math.max(0, wait);
}

/** The occasion a change of mood speaks of: coming back to rest after work is a done, a mood keeps quiet while the assistant speaks. */
function occasionOfMoodChange(previous: SlimeMood | null, next: SlimeMood): AvatarOccasion | null {
  if (next === "speaking") return null;
  if (next === "idle" && (previous === "working" || previous === "thinking")) return "done";
  return next;
}
