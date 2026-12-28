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
  private readonly deps: SlimeLifeDeps;

  constructor(deps: SlimeLifeDeps) {
    this.deps = deps;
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
    const pending = this.pending;
    if (pending && at >= pending.at) {
      this.pending = null;
      return this.say(pending.occasion, at);
    }
    if (at >= this.nextAmbientAt && this.pending === null && this.mood !== null) {
      this.windowTick += 1;
      this.planAmbient(at);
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

/** The occasion a change of mood speaks of: coming back to rest after work is a done, a mood keeps quiet while the assistant speaks. */
function occasionOfMoodChange(previous: SlimeMood | null, next: SlimeMood): AvatarOccasion | null {
  if (next === "speaking") return null;
  if (next === "idle" && (previous === "working" || previous === "thinking")) return "done";
  return next;
}
