/**
 * The memory of what the Slime read aloud (spec R12), kept in the app: a reply is read once, and
 * a window that comes back reads nothing old. The reading itself lives in `src/slime/voice/`, in
 * the reader that asks the daemon for its audio; the speech synthesis of the browser that read
 * here before is gone. The echo needs the memory: the microphone hears what is read, and the
 * window of the echo opens when the reading is over.
 */

import type { SlimeSpokenReply } from "./echo";

/** The replies read aloud recently, for the echo check. Kept at the module, shared by every reader. */
const spokenReplies: SlimeSpokenReply[] = [];
const SPOKEN_REPLIES_MAX = 40;

export function noteSpokenReply(text: string, at: number): void {
  spokenReplies.push({ text, at });
  while (spokenReplies.length > SPOKEN_REPLIES_MAX) {
    spokenReplies.shift();
  }
}

export function recentSpokenReplies(): readonly SlimeSpokenReply[] {
  return spokenReplies;
}

export function forgetSpokenReplies(): void {
  spokenReplies.length = 0;
}
