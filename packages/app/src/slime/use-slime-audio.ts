import { useEffect, useMemo, useRef } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { queryClient as appQueryClient } from "@/data/query-client";
import { dictationStore } from "@/dictation";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { useVoiceAudioEngineOptional, useVoiceOptional } from "@/contexts/voice-context";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import type { AudioEngine } from "@/audio";
import {
  APP_SETTINGS_QUERY_KEY,
  DEFAULT_CLIENT_SETTINGS,
  type AppSettings,
} from "@/hooks/use-settings/storage";
import { isSlimeAssistantAgent } from "./assistant/agent-store";
import { recentSpokenReplies } from "./speak";
import { isEchoOfRecentReply } from "./echo";
import { LiveShortcutsRunner } from "./live-shortcuts-runner";
import { runSlimeCommand } from "./slime-actions";
import { subscribeAssistantReplies, subscribeSlimeTranscripts } from "./slime-transcripts";
import { slimeVoiceStateOf } from "./use-slime-state";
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
 * replies it reads aloud. Every window that draws the Slime holds a reader that says it listens,
 * the floating surface included: it mirrors the states of the reading and can be named the
 * speaker. Only the window that carries the voice asks the readings; whichever the daemon names
 * speaker plays, on a phone and on the desktop alike, through the engine of the app.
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
      // the sentence is exact: the chunks were joined into a fresh array. The signal is the only
      // stop: the engine is shared with the voice mode and the sounds of the plugins, and a stop
      // of the reader must never cut what plays elsewhere.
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
  };
}

export interface SlimeSpeechMount {
  /** True while this window draws the Slime: the audience of the daemon, surface included. */
  mounted: boolean;
  /** The window carries the voice of the Slime: the fact the widget already holds. */
  isVoiceWindow: boolean;
  /** The reading is wanted here: the setting on, and no voice mode. */
  asks: boolean;
  /** The language of the app, as a BCP 47 tag, or null. */
  lang: string | null;
}

/**
 * Mounts the reader of the Slime. Every window that draws the Slime says that it listens, the
 * floating surface included: each one receives the states of the reading and can be named the
 * speaker, and whichever the daemon names plays. Only the window that carries the voice asks
 * (one asker, any speaker). The fact of the voice window comes from the caller, which holds it
 * already: the bridge event must be listened to once.
 */
export function useReadAloud(input: SlimeSpeechMount): void {
  const { t } = useTranslation();
  const seated = input.mounted;
  const asks = seated && input.isVoiceWindow && input.asks;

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
      isSlimeAgent: isSlimeAssistantAgent,
      // The switch of the other sessions is read through a function, at each reply: flipping it
      // changes nothing the reader is built of, so the reader is never rebuilt.
      readsOtherSessions: () =>
        appQueryClient.getQueryData<AppSettings>(APP_SETTINGS_QUERY_KEY)?.slimeReadSessionReplies ??
        DEFAULT_CLIENT_SETTINGS.slimeReadSessionReplies,
      subscribeReplies: subscribeAssistantReplies,
      publishReading: (reading) => {
        slimeVoiceMirrorStore.setState({ reading });
      },
      publishOtherVoice: (voice) => {
        slimeVoiceMirrorStore.setState({ otherVoice: voice });
      },
    });
  }, [client, player]);

  // The subscriptions start from the effect of the mount, never from a render: a render that
  // never commits must leave nothing listening on the wire.
  useEffect(() => {
    if (reader === null) return undefined;
    reader.start();
    return () => {
      reader.dispose();
      resetSlimeVoiceMirror();
    };
  }, [reader]);

  // The reader that asks for the surfaces is the seated one: at most one of this window's
  // readers sits, so the stop and the sample of the settings reach it.
  useEffect(() => {
    if (reader === null || !seated) return undefined;
    holdSlimeSpeechReader(reader);
    return () => {
      holdSlimeSpeechReader(null);
    };
  }, [reader, seated]);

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

  // The voice of this window is told to the daemon, so the other windows mirror it: listening
  // while the microphone is held, thinking while the voice mode waits, idle otherwise.
  const voice = useVoiceOptional();
  const ownVoice = slimeVoiceStateOf(voice?.phase ?? "disabled", isDictating);
  useEffect(() => {
    reader?.setOwnVoice(ownVoice);
  }, [reader, ownVoice]);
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
