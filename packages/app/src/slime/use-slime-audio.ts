import { useEffect, useMemo, useRef } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { dictationStore } from "@/dictation";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { useVoiceAudioEngineOptional } from "@/contexts/voice-context";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import type { AudioEngine } from "@/audio";
import { recentSpokenReplies } from "./speak";
import { isEchoOfRecentReply } from "./echo";
import { LiveShortcutsRunner } from "./live-shortcuts-runner";
import { runSlimeCommand } from "./slime-actions";
import { subscribeAssistantReplies, subscribeSlimeTranscripts } from "./slime-transcripts";
import {
  createSlimeSpeechReader,
  holdSlimeSpeechReader,
  resetSlimeVoiceMirror,
  type SlimeSpeechClient,
  type SlimeSpeechPlayer,
  type SlimeSpeechReader,
} from "./voice";
import { slimeVoiceMirrorStore } from "./voice/store";

/**
 * The audio behaviours of the Slime, mounted from the widget while it is shown: the spoken
 * shortcuts that run while a dictation is heard (never on the surface of the floating window, and
 * never when the setting is off), and the reader that asks the daemon for the audio of the
 * replies it reads aloud. Every window that shows the Slime holds a reader: the one that carries
 * the voice holds the seat of the speaker and asks the readings, the others mirror the states
 * alone. Native windows read through the same daemon: the audio comes back through the engine of
 * the app, wherever it runs.
 */

/** The daemon that reads: the first host with a client that says its Slime has a voice. */
function selectSlimeSpeechClient(sessions: Record<string, SessionState>): SlimeSpeechClient | null {
  for (const session of Object.values(sessions)) {
    const client = session.client;
    if (client === null) continue;
    if (session.serverInfo?.features?.slimeSpeech !== true) continue;
    return client;
  }
  return null;
}

/** The engine of the app, as the narrow player the reader drives: PCM in, its end out. */
function createSlimeAudioPlayer(engine: AudioEngine): SlimeSpeechPlayer {
  return {
    play(input, signal) {
      // Signed PCM of 16 bits, little endian, one channel; the MIME names its rate. The buffer of
      // the sentence is exact: the chunks were joined into a fresh array.
      const bytes = input.bytes;
      const buffer = bytes.buffer as ArrayBuffer;
      return engine
        .play(
          {
            size: bytes.byteLength,
            type: `audio/pcm;rate=${input.sampleRate}`,
            arrayBuffer: async () => buffer,
          },
          signal,
        )
        .then(() => undefined);
    },
    stop() {
      engine.stop();
      engine.clearQueue();
    },
  };
}

export interface SlimeSpeechMount {
  /** True while the widget listens: not on the surface of the floating window. */
  mounted: boolean;
  /** The window carries the voice of the Slime: the fact the widget already holds. */
  isVoiceWindow: boolean;
  /** The reading is wanted here: the setting on, and no voice mode. */
  asks: boolean;
  /** The language of the app, as a BCP 47 tag, or null. */
  lang: string | null;
}

/**
 * Mounts the reader of the Slime. A window that shows the Slime and reads says that it listens;
 * the daemon answers whether it is the speaker, and only the speaker asks. Everything else, on a
 * phone and on the desktop alike, plays through the same engine and mirrors the same states. The
 * fact of the voice window comes from the caller, which holds it already: the bridge event must
 * be listened to once.
 */
export function useReadAloud(input: SlimeSpeechMount): void {
  const { t } = useTranslation();
  const seated = input.mounted && input.isVoiceWindow;
  const asks = seated && input.asks;

  const asksRef = useRef(asks);
  asksRef.current = asks;
  const langRef = useRef(input.lang);
  langRef.current = input.lang;
  const noVoiceRef = useRef(t("slime.voice.noVoice"));
  noVoiceRef.current = t("slime.voice.noVoice");

  const engine = useVoiceAudioEngineOptional();
  const client = useSessionStore((state) => selectSlimeSpeechClient(state.sessions));
  const player = useMemo(() => (engine === null ? null : createSlimeAudioPlayer(engine)), [engine]);

  const reader = useMemo<SlimeSpeechReader | null>(() => {
    if (client === null || player === null) return null;
    return createSlimeSpeechReader({
      client,
      player,
      lang: () => langRef.current,
      noVoiceSentence: () => noVoiceRef.current,
      isDictating: () => dictationStore.getState().activeCaptureTargetKey !== null,
      subscribeReplies: subscribeAssistantReplies,
      publishReading: (reading) => {
        slimeVoiceMirrorStore.setState({ reading });
      },
      publishOtherVoice: (voice) => {
        slimeVoiceMirrorStore.setState({ otherVoice: voice });
      },
    });
  }, [client, player]);

  useEffect(() => {
    if (reader === null) return undefined;
    holdSlimeSpeechReader(reader);
    return () => {
      holdSlimeSpeechReader(null);
      reader.dispose();
      resetSlimeVoiceMirror();
    };
  }, [reader]);

  useEffect(() => {
    reader?.setSeated(seated);
  }, [reader, seated]);

  useEffect(() => {
    reader?.setAsking(asks);
  }, [reader, asks]);

  // A dictation is seen through the dictation store, not through a prop: the reader stops while
  // the microphone is held, whichever target dictates.
  const isDictating = useStore(dictationStore, (state) => state.activeCaptureTargetKey !== null);
  useEffect(() => {
    reader?.setDictating(isDictating);
  }, [reader, isDictating]);
}

/**
 * Runs the spoken shortcuts while `enabled` holds, and executes the commands only while
 * `runsCommands` holds as well. Both stay mounted in every window that listens: the filter that
 * strips an already-decided phrase from a final transcript must live everywhere (the partials
 * reach every window), while a command runs in the one window that carries the voice only.
 * Mount once.
 */
export function useSpokenShortcuts(
  enabled: boolean,
  runsCommands: boolean,
  stopSpeaking: () => void,
): void {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const runsCommandsRef = useRef(runsCommands);
  runsCommandsRef.current = runsCommands;
  const stopSpeakingRef = useRef(stopSpeaking);
  stopSpeakingRef.current = stopSpeaking;

  useEffect(() => {
    if (!enabled) return undefined;
    // The microphone hears what the app reads: an echo of a reply read aloud in the last thirty
    // seconds never reaches the shortcuts, and passes through the filter untouched.
    const hears = (text: string): boolean =>
      isEchoOfRecentReply(text, recentSpokenReplies(), Date.now());
    const runner = new LiveShortcutsRunner({
      isEnabled: () => enabledRef.current && runsCommandsRef.current,
      now: Date.now,
      schedule: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        return () => clearTimeout(timer);
      },
      subscribePartials: (onPartial) =>
        subscribeSlimeTranscripts({
          onPartial: (text, dictationId) => {
            if (!hears(text)) onPartial(text, dictationId);
          },
        }),
      onCommand: (kind) => {
        runSlimeCommand(kind, { stopSpeaking: () => stopSpeakingRef.current() });
      },
    });
    // The final of a dictation goes through this filter before it reaches a composer or an agent:
    // an echo of what the Slime read delivers nothing, and what the runner already decided comes
    // off the order, whose remainder alone is delivered.
    const unregisterFilter = registerFinalTranscriptFilter((text) => {
      if (hears(text)) {
        runner.reset();
        return "";
      }
      return runner.applyFinal(text);
    });
    return () => {
      unregisterFilter();
      runner.dispose();
    };
  }, [enabled]);
}
