import { useEffect, useMemo, useRef } from "react";
import { isWeb } from "@/constants/platform";
import { createWebSpeechPort, recentSpokenReplies, SlimeSpeaker } from "./speak";
import { isEchoOfRecentReply } from "./echo";
import { LiveShortcutsRunner } from "./live-shortcuts-runner";
import { runSlimeCommand } from "./slime-actions";
import { subscribeAssistantReplies, subscribeSlimeTranscripts } from "./slime-transcripts";

/**
 * The audio behaviours of the Slime, mounted from the widget: the spoken shortcuts that run while
 * a dictation is heard (whatever the setting says, and never when it is off), and the replies read
 * aloud on web and Electron when `slimeReadAloud` is on.
 */

/** Runs the spoken shortcuts while `enabled` holds. Mount once. */
export function useSpokenShortcuts(enabled: boolean, stopSpeaking: () => void): void {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const stopSpeakingRef = useRef(stopSpeaking);
  stopSpeakingRef.current = stopSpeaking;

  useEffect(() => {
    if (!enabled) return undefined;
    // The microphone hears what the app reads: an echo of a reply read aloud in the last thirty
    // seconds never reaches the shortcuts.
    const hears = (text: string): boolean =>
      isEchoOfRecentReply(text, recentSpokenReplies(), Date.now());
    const runner = new LiveShortcutsRunner({
      isEnabled: () => enabledRef.current,
      now: Date.now,
      schedule: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        return () => clearTimeout(timer);
      },
      subscribeTranscripts: (listener) =>
        subscribeSlimeTranscripts({
          onPartial: (text) => {
            if (!hears(text)) listener.onPartial(text);
          },
          onFinal: (text) => {
            if (!hears(text)) listener.onFinal(text);
          },
        }),
      onCommand: (kind) => {
        runSlimeCommand(kind, { stopSpeaking: () => stopSpeakingRef.current() });
      },
    });
    return () => runner.dispose();
  }, [enabled]);
}

/**
 * The speaker of the replies, on web and Electron only: null elsewhere, native reads nothing in
 * this round. Reads the final answer of an agent when `enabled` holds, and stops when it drops.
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
    const unsubscribe = subscribeAssistantReplies((text) => {
      speaker.speakReply(text);
    });
    return () => {
      unsubscribe();
      speaker.cancel();
    };
  }, [speaker]);

  return speaker;
}
