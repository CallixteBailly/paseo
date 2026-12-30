import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { dictationStore, selectDictation } from "@/dictation";
import { CHIBI_FRAME_MS } from "./chibi/chibi-frame";
import type { SlimeHearing } from "./SlimeAvatar";
import { VOICE_ECHO_MS, voiceLevelOf, voiceLevelStep } from "./voice-level";

/**
 * What the microphone hears, for the Slime of this window. The level of the capture that holds the
 * microphone (the talk, a dictation, the open ear of the wake word) is followed at the pace of the
 * figure: it rises in the attack and falls in the release, and a surge leaves an echo that spreads
 * and fades. The step of the loop is pure, so a test drives it; the hook only reads the store and
 * runs the loop while the microphone is on, then until the level has settled.
 */

/** The least jump of the level over a frame that starts an echo: a surge. */
export const VOICE_ECHO_JUMP = 0.3;
/** Under this a falling level is silence: it is set to nothing, and the loop may stop. */
const SETTLED = 0.004;

/** What the loop keeps between two of its ticks. */
export interface HearingMemory {
  /** The level shown at the last tick. */
  readonly shown: number;
  /** When the last echo began, on the clock of the loop; null without one. */
  readonly echoAt: number | null;
  /** The moment of the last tick; null before the first of a run. */
  readonly tickAt: number | null;
}

export const HEARING_AT_REST: HearingMemory = { shown: 0, echoAt: null, tickAt: null };
const SILENCE: SlimeHearing = { level: 0, echo: 1 };

/**
 * One tick of the loop, pure: the level steps toward the voice the microphone publishes, a surge
 * echoes unless one is still spreading, and an echo spreads over VOICE_ECHO_MS. A first tick of a
 * run counts one frame. A voice that fell under the least step is silence.
 */
export function hearingTick(
  memory: HearingMemory,
  volume: number,
  now: number,
): { readonly memory: HearingMemory; readonly hearing: SlimeHearing } {
  const elapsed = memory.tickAt === null ? CHIBI_FRAME_MS : Math.max(0, now - memory.tickAt);
  const heard = voiceLevelOf(volume);
  const before = memory.shown;
  const shown = heard === 0 && before < SETTLED ? 0 : voiceLevelStep(before, heard, elapsed);
  let echoAt = memory.echoAt;
  if (heard - before >= VOICE_ECHO_JUMP && (echoAt === null || now - echoAt >= VOICE_ECHO_MS)) {
    echoAt = now;
  }
  let echo = 1;
  if (echoAt !== null) {
    echo = Math.min(1, (now - echoAt) / VOICE_ECHO_MS);
    if (echo === 1) echoAt = null;
  }
  return { memory: { shown, echoAt, tickAt: now }, hearing: { level: shown, echo } };
}

/** Whether the loop has nothing left to follow: no voice heard, no level shown, no echo spreading. */
export function hearingSettled(memory: HearingMemory, volume: number): boolean {
  return memory.shown === 0 && memory.echoAt === null && voiceLevelOf(volume) === 0;
}

/** The level the microphone publishes now; nothing when no capture holds it. */
function volumeOfNow(): number {
  const state = dictationStore.getState();
  const key = state.activeCaptureTargetKey;
  return key === null ? 0 : selectDictation(state, key).volume;
}

/**
 * What the microphone hears. The loop runs while a capture holds the microphone and until the
 * level settles afterwards: nothing ticks, and nothing redraws, while the Slime is silent.
 */
export function useSlimeHearing(): SlimeHearing {
  const captureOn = useStore(dictationStore, (state) => state.activeCaptureTargetKey !== null);
  const [hearing, setHearing] = useState<SlimeHearing>(SILENCE);
  const memory = useRef<HearingMemory>(HEARING_AT_REST);
  useEffect(() => {
    if (!captureOn && hearingSettled(memory.current, 0)) return undefined;
    // A run starts from one frame: the time since the last run is not a step of the level.
    memory.current = { ...memory.current, tickAt: null };
    const timer = setInterval(() => {
      const now = performance.now();
      const volume = volumeOfNow();
      const next = hearingTick(memory.current, volume, now);
      memory.current = next.memory;
      // A microphone on and silent changes nothing shown: nothing redraws for it.
      setHearing((previous) =>
        previous.level === next.hearing.level && previous.echo === next.hearing.echo
          ? previous
          : next.hearing,
      );
      if (hearingSettled(next.memory, volume)) clearInterval(timer);
    }, CHIBI_FRAME_MS);
    return () => clearInterval(timer);
  }, [captureOn]);
  return hearing;
}
