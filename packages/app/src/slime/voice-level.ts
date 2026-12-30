/**
 * The hearing of the Slime, pure so a test and the widget read the same numbers: how the level of
 * the microphone becomes a level from 0 to 1, how that level rises and falls, and what the hearing
 * draws for it, the ring, its echo and the lift of the body. Nothing here reads a clock or a store.
 */

/** How fast the shown level rises toward a louder voice, in ms: a voice is answered at once. */
export const VOICE_LEVEL_ATTACK_MS = 60;
/** How fast it falls toward a quieter one, in ms: a voice is not dropped at once. */
export const VOICE_LEVEL_RELEASE_MS = 160;
/** The level of the microphone under which nothing is heard. The capture publishes its RMS times
 * two, and speech reads about 0.12. */
export const VOICE_LEVEL_FLOOR = 0.04;
/** The level at which the voice is whole: the ring is bright and the body lifted. */
export const VOICE_LEVEL_FULL = 0.5;
/** How long the echo of a surge takes to spread out and fade, in ms. */
export const VOICE_ECHO_MS = 180;
/** How high a voice lifts the body at most, as a share of its size. */
export const VOICE_LIFT_SHARE = 0.04;

const RING_REST_RADIUS = 46;
const RING_REST_OPACITY = 0.6;
const RING_REST_WIDTH = 1.6;
const RING_REST_SPREAD = 2;
/** The ink of an ear that hears in standby: less than a microphone held for the owner. */
const EAR_OPACITY = 0.85;

/** The level of the microphone as a share from 0 to 1: nothing under the floor, whole at full. */
export function voiceLevelOf(volume: number): number {
  if (!Number.isFinite(volume) || volume <= VOICE_LEVEL_FLOOR) return 0;
  return Math.min(1, (volume - VOICE_LEVEL_FLOOR) / (VOICE_LEVEL_FULL - VOICE_LEVEL_FLOOR));
}

/** One step of the shown level toward the heard one, `elapsedMs` later: up in the attack, down in
 * the release. A step of no time moves nothing, and no step passes the voice it follows. */
export function voiceLevelStep(shown: number, heard: number, elapsedMs: number): number {
  const tau = heard > shown ? VOICE_LEVEL_ATTACK_MS : VOICE_LEVEL_RELEASE_MS;
  const reach = 1 - Math.exp(-Math.max(0, elapsedMs) / tau);
  return shown + (heard - shown) * reach;
}

/** What the hearing draws, for the ring and for the body. */
export interface HearingLook {
  /** The level, 0 to 1, read within its bounds. */
  readonly level: number;
  /** Whether the ring is drawn at all. */
  readonly ring: boolean;
  /** The ink of the ring, 0 to 1. */
  readonly opacity: number;
  /** The width of the ring, in points of the square. */
  readonly width: number;
  /** How far the ring stands from its resting radius, in points. */
  readonly spread: number;
  /** The ink of the echo, 0 to 1; 0 without one. */
  readonly echo: number;
  /** How far the echo spread, 0 to 1. */
  readonly echoSpread: number;
  /** How high the body is lifted, as a share of its size. */
  readonly lift: number;
}

/** The radius the hearing ring rests at, for the one who draws it. */
export function hearingRingRadius(): number {
  return RING_REST_RADIUS;
}

/**
 * What the hearing draws. A microphone held for the owner wears the ring from its rest, and a
 * voice brightens it, thickens it, spreads it and lifts the body; the open ear of the wake word
 * wears no ring in standby until something is heard, and lifts nothing: a body asleep stays on
 * the ground. An echo fades as it spreads, over VOICE_ECHO_MS. Under Reduce Motion the body
 * stays on the ground: the ink alone answers.
 */
export function hearingOf(input: {
  listening: boolean;
  level: number;
  /** How far the last echo spread, 0 to 1; 1 once it is gone. */
  echo: number;
  reduceMotion: boolean;
}): HearingLook {
  const level = Math.min(1, Math.max(0, Number.isFinite(input.level) ? input.level : 0));
  const echo = Math.min(1, Math.max(0, Number.isFinite(input.echo) ? input.echo : 1));
  const ring = input.listening || level > 0;
  let opacity = 0;
  if (ring) {
    // A microphone held for the owner wears the ring from its rest; the ear in standby only by
    // what it hears.
    opacity = input.listening ? RING_REST_OPACITY + 0.4 * level : EAR_OPACITY * level;
  }
  return {
    level,
    ring,
    opacity,
    width: RING_REST_WIDTH + 1.4 * level,
    spread: RING_REST_SPREAD * level,
    echo: echo < 1 ? 0.5 * (1 - echo) : 0,
    echoSpread: echo,
    lift: input.listening && !input.reduceMotion ? VOICE_LIFT_SHARE * level : 0,
  };
}
