import { useSyncExternalStore } from "react";
import type { SlimeVoiceState } from "@getpaseo/protocol/slime/types";
import type { SlimeSpeechReader } from "./reader";
import {
  IDLE_SPEECH_READING,
  slimeReadingSpeaks,
  slimeSpeechSnapshotOf,
  slimeVoiceMirrorStore,
  type SlimeSpeechReading,
  type SlimeSpeechSnapshot,
} from "./store";

/**
 * What the other surfaces of the app take from the voice of the Slime: the stop that the quick
 * view and the menus call, and the states the mood and the composer read. The reader itself is
 * mounted by `useReadAloud` in `src/slime/use-slime-audio.ts`.
 */

/**
 * The reader mounted in this window, if any. Each window owns one; the module holds the last one
 * mounted, which is the only one in a window.
 */
let mountedReader: SlimeSpeechReader | null = null;

/** @internal Called by the mount of the reader, not by the surfaces. */
export function holdSlimeSpeechReader(reader: SlimeSpeechReader | null): void {
  mountedReader = reader;
}

/** Stops the reading in progress and forgets what is queued: the spoken stop, the quick view, the menus. */
export function stopSlimeSpeech(): void {
  mountedReader?.stop();
}

/**
 * Asks the reader of this window to read these sentences now, and waits for the outcome of the
 * ask: the speech id, or null when nothing will be read here. The ask goes through the reader
 * so the reading is its own and its audio is played by this window, instead of an ask of the
 * wire whose chunks every reader drops.
 */
export function speakSlimeSpeech(
  sentences: readonly string[],
): Promise<{ speechId: string | null }> {
  if (mountedReader === null) return Promise.resolve({ speechId: null });
  return mountedReader.speak(sentences);
}

/**
 * The state of the reading: idle, or the speech id, its state and the index of its sentence; a
 * refusal of the daemon comes as its sentence, never as a thrown error.
 */
export function useSlimeSpeechSnapshot(): SlimeSpeechSnapshot {
  return useSyncExternalStore(
    slimeVoiceMirrorStore.subscribe,
    () => slimeSpeechSnapshotOf(slimeVoiceMirrorStore.getState().reading),
    () => slimeSpeechSnapshotOf(slimeVoiceMirrorStore.getState().reading),
  );
}

/**
 * True while a daemon reads to its Slime, whoever plays it: the mood of the Slime says speaking
 * then, on every window that shows it.
 */
export function useSlimeSpeechSpeaking(): boolean {
  return useSyncExternalStore(
    slimeVoiceMirrorStore.subscribe,
    () => slimeReadingSpeaks(slimeVoiceMirrorStore.getState().reading.state),
    () => slimeReadingSpeaks(slimeVoiceMirrorStore.getState().reading.state),
  );
}

/**
 * The voice of another client of the daemon, listened, thinking or on standby, heard while this
 * one is silent: the mood of this Slime wears it then.
 */
export function useSlimeOtherVoice(): SlimeVoiceState | null {
  return useSyncExternalStore(
    slimeVoiceMirrorStore.subscribe,
    () => slimeVoiceMirrorStore.getState().otherVoice,
    () => slimeVoiceMirrorStore.getState().otherVoice,
  );
}

/** Resets what this window mirrors: the reader that published it is going away. */
export function resetSlimeVoiceMirror(): void {
  slimeVoiceMirrorStore.setState({ reading: IDLE_SPEECH_READING, otherVoice: null });
}

export { IDLE_SPEECH_READING, slimeReadingSpeaks, slimeVoiceMirrorStore };
export type { SlimeSpeechReading, SlimeSpeechSnapshot };
export { createSlimeSpeechReader } from "./reader";
export type {
  SlimeSpeechAudioChunkPayload,
  SlimeSpeechClient,
  SlimeSpeechPlayer,
  SlimeSpeechReader,
  SlimeSpeechReaderDeps,
  SlimeSpeechStateEventPayload,
  SlimeVoiceStateChangedPayload,
} from "./reader";
