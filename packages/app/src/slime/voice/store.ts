import { createStore } from "zustand/vanilla";
import type { SlimeSpeechState } from "@getpaseo/protocol/slime/speech";
import type { SlimeVoiceState } from "@getpaseo/protocol/slime/types";

/**
 * What every Slime of this window mirrors: what a daemon reads, whoever plays it, and the voice
 * of another client while this one is silent. The reader writes it; the mood of the Slime and
 * the quick view read it.
 */

export interface SlimeSpeechReading {
  /** The reading in flight, or null when nothing is read on the daemons this window hears. */
  speechId: string | null;
  state: SlimeSpeechState | null;
  /** The sentence the reading is at. */
  sentenceIndex: number;
  /** The sentence of a refusal of the daemon, when it gave one. */
  error: string | null;
}

export interface SlimeVoiceMirrorState {
  reading: SlimeSpeechReading;
  /** The voice of another client, while this one is silent. */
  otherVoice: SlimeVoiceState | null;
}

export const IDLE_SPEECH_READING: SlimeSpeechReading = {
  speechId: null,
  state: null,
  sentenceIndex: 0,
  error: null,
};

export const slimeVoiceMirrorStore = createStore<SlimeVoiceMirrorState>(() => ({
  reading: IDLE_SPEECH_READING,
  otherVoice: null,
}));

/** True while a reading is heard, whoever plays it: the mood of the Slime says speaking then. */
export function slimeReadingSpeaks(state: SlimeSpeechState | null): boolean {
  return state === "queued" || state === "synthesizing" || state === "playing";
}

/** The state of the reading, as the quick view and the mood read it. */
export type SlimeSpeechSnapshot =
  | { kind: "idle" }
  | { kind: "reading"; speechId: string; state: SlimeSpeechState | null; sentenceIndex: number }
  | { kind: "refused"; sentence: string };

function selectSnapshot(reading: SlimeSpeechReading): SlimeSpeechSnapshot {
  if (reading.error !== null) return { kind: "refused", sentence: reading.error };
  if (reading.speechId === null) return { kind: "idle" };
  return {
    kind: "reading",
    speechId: reading.speechId,
    state: reading.state,
    sentenceIndex: reading.sentenceIndex,
  };
}

/**
 * The snapshot of the reading, cached against the reading it came from: the hooks that read it
 * through `useSyncExternalStore` must hand back the same value between two writes of the store,
 * or React would render without end.
 */
let cachedReading: SlimeSpeechReading = IDLE_SPEECH_READING;
let cachedSnapshot: SlimeSpeechSnapshot = selectSnapshot(cachedReading);

export function slimeSpeechSnapshotOf(reading: SlimeSpeechReading): SlimeSpeechSnapshot {
  if (reading !== cachedReading) {
    cachedReading = reading;
    cachedSnapshot = selectSnapshot(reading);
  }
  return cachedSnapshot;
}
