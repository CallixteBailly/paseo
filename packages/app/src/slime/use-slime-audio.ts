import { useEffect, useMemo, useRef } from "react";
import { isWeb } from "@/constants/platform";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { createWebSpeechPort, recentSpokenReplies, SlimeSpeaker } from "./speak";
import { isEchoOfRecentReply } from "./echo";
import { LiveShortcutsRunner } from "./live-shortcuts-runner";
import { runSlimeCommand } from "./slime-actions";
import { subscribeAssistantReplies, subscribeSlimeTranscripts } from "./slime-transcripts";

/**
 * The audio behaviours of the Slime, mounted from the widget while it is shown: the spoken
 * shortcuts that run while a dictation is heard (never on the surface of the floating window, and
 * never when the setting is off), and the replies read aloud on web and Electron when
 * `slimeReadAloud` is on and the voice mode is off.
 */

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

/**
 * The speaker of the replies, on web and Electron only: null elsewhere, native reads nothing in
 * this round. Reads the whole reply of a turn when `enabled` holds, never while the voice mode is
 * active (the daemon reads the reply itself then), and stops when it drops.
 */
export function useReadAloud(enabled: boolean, lang: string | null): SlimeSpeaker | null {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const langRef = useRef(lang);
  langRef.current = lang;

  const port = useMemo(() => (isWeb && enabled ? createWebSpeechPort() : null), [enabled]);
  const speaker = useMemo(
    () =>
      port === null
        ? null
        : new SlimeSpeaker({
            port,
            isEnabled: () => enabledRef.current,
            lang: () => langRef.current,
          }),
    [port],
  );

  useEffect(() => {
    if (speaker === null) return undefined;
    const unsubscribe = subscribeAssistantReplies({
      onReply: (text) => {
        speaker.speakReply(text);
      },
      onUserMessage: () => {
        // A new order cancels what is being read.
        speaker.cancel();
      },
    });
    return () => {
      unsubscribe();
      speaker.cancel();
    };
  }, [speaker]);

  // The setting going off, or the voice mode coming on, stops a reading in flight.
  useEffect(() => {
    if (!enabled) speaker?.cancel();
  }, [enabled, speaker]);

  return speaker;
}
