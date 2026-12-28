import { normalizeSpokenOrder } from "@getpaseo/protocol/slime/local-commands";

/**
 * The echo: the microphone hears what the app reads. A heard sentence of twenty-four normalized
 * characters or more that matches a reply read aloud in the last thirty seconds is dropped.
 */

/** How long a reply read aloud can still echo, in milliseconds. */
export const ECHO_WINDOW_MS = 30_000;
/** The shortest sentence an echo is heard in, in normalized characters. */
export const ECHO_MIN_LENGTH = 24;

/** A reply the app read aloud, and when. */
export interface SlimeSpokenReply {
  text: string;
  /** The moment the reading began, in milliseconds on the clock of the caller. */
  at: number;
}

/** True when `heard` is an echo of a reply read aloud in the last thirty seconds. */
export function isEchoOfRecentReply(
  heard: string,
  spokenRecently: readonly SlimeSpokenReply[],
  nowMs: number,
): boolean {
  const normalized = normalizeSpokenOrder(heard);
  if (normalized.length < ECHO_MIN_LENGTH) {
    return false;
  }
  for (const spoken of spokenRecently) {
    if (nowMs - spoken.at > ECHO_WINDOW_MS) {
      continue;
    }
    if (normalizeSpokenOrder(spoken.text) === normalized) {
      return true;
    }
  }
  return false;
}
