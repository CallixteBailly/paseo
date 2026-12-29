import type { AudioCaptureStartFailure } from "@/audio";
import {
  dictationStore,
  selectDictation,
  type DictationStore,
  type DictationTarget,
} from "@/dictation";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { mountedShortcutsRunner } from "../live-shortcuts-runner";
import { stopReading } from "../quick-view-reading";
import { subscribeAssistantReplies, subscribeSlimeTranscripts } from "../slime-transcripts";
import { sendTalkOrder } from "./talk-order";
import { TalkController, type TalkControllerDeps } from "./talk-controller";
import {
  EarController,
  SLIME_EAR_TARGET,
  type EarControllerDeps,
  type EarWakeWindow,
} from "./ear-controller";
import { slimeEarStateStore } from "./ear-state";
import { WAKE_OPEN_MS } from "./wake-gate";

/**
 * The ear of this window: the wiring that drives the controller of the ear on the app's own
 * pieces. It builds the talk the ear keeps going (a talk controller of its own, whose dictation
 * opens on the target of the ear), registers the filters that take the finals of that target
 * alone, watches the dictations for the ends the talk must hear, and publishes the state the
 * look and the line of status wear. One ear per window, built on the first use and kept for the
 * life of the window.
 */

/** What a test may hand to the ear of this window instead of the app's own pieces. */
export interface SlimeEarOptions {
  /** The dictations of this window: the singleton, unless a test hands a harness store. */
  dictation?: DictationStore;
  /** Where passed orders go: the staging of the quick view, unless a test records them. */
  send?: (order: string, serverId: string) => void;
  /** The spoken shortcuts of an order that passed the gate; a test answers its own. */
  applySpokenShortcut?: (order: string) => string;
  /** The replies of the agents; a test emits its own. */
  subscribeReplies?: EarControllerDeps["subscribeReplies"];
}

/** The ear of this window, as the wiring holds it. */
export interface SlimeEar {
  /** The controller of the ear: the wiring starts and stops it as its reasons stand. */
  controller: EarController;
  /** The talk the ear keeps going, on the target of the ear. */
  talk: TalkController;
  /** The dictations the ear's talk opens on. */
  dictation: DictationStore;
  /** True while a dictation runs that is not a talk of the ear. */
  otherDictationRunning(): boolean;
}

/**
 * The dictation target the talk of the ear opens. The controller hands the talk's own target to
 * its dictation dependencies; the ear opens it under the target of the ear instead, so the
 * finals of a composer, of the talk button or of any other dictation never reach the gate.
 */
function earTargetOf(target: DictationTarget): DictationTarget {
  return { key: SLIME_EAR_TARGET, sendsTo: SLIME_EAR_TARGET, open: target.open };
}

/**
 * Opens the dictation of the ear, answering why the microphone did not open, or null. The same
 * shape as the talk button's: a talk that ended empty or failed leaves its session for a retry
 * no ear UI offers, so it is dropped here and the next talk starts clean.
 */
async function startEarDictation(
  dictation: DictationStore,
  target: DictationTarget,
  serverId: string,
): Promise<AudioCaptureStartFailure | null> {
  await dictation.cancel(target.key);
  const failure = await dictation.start({ target, serverId, muteOutput: true });
  if (failure !== null) {
    return failure;
  }
  // The store also answers null when it refused the start (another dictation holds the
  // microphone): no session appeared, and the talk must know the microphone never opened.
  if (dictation.getState().sessionsByTargetKey[target.key] === undefined) {
    return "startFailed" as const;
  }
  return null;
}

/** Builds the ear of this window on the app's own pieces, or on what a test hands over. */
export function createSlimeEar(options: SlimeEarOptions = {}): SlimeEar {
  const dictation = options.dictation ?? dictationStore;
  const send = options.send ?? ((order, serverId) => sendTalkOrder({ serverId, text: order }));
  const applySpokenShortcut =
    options.applySpokenShortcut ??
    // The runner of the spoken shortcuts of this window, the same the talk applies to its own
    // final, and its echo rule: a phrase the live tracking already ran stands spent in it, so
    // the ear never runs one twice, and an echo of a reply read aloud delivers nothing. Null
    // while the shortcuts are off: the order goes on whole.
    ((order: string): string => {
      const shortcuts = mountedShortcutsRunner();
      if (shortcuts === null) {
        return order;
      }
      if (shortcuts.isEcho(order)) {
        shortcuts.runner.reset();
        return "";
      }
      return shortcuts.runner.applyFinal(order);
    });

  let ear: EarController;
  const earTalkDeps: TalkControllerDeps = {
    startDictation: async (target, serverId) => {
      const failure = await startEarDictation(dictation, earTargetOf(target), serverId);
      if (failure === null) {
        return null;
      }
      // A microphone that is refused, absent, or impossible here stops the ear for good: the
      // switch stays on, and the next show of the companion tries again. A busy microphone is a
      // race the ear waits out on the rhythm of the way.
      if (failure !== "startFailed") {
        ear.dictationFailed();
      }
      return failure;
    },
    confirmDictation: async () => {
      await dictation.confirm(SLIME_EAR_TARGET, { autoSend: true });
      // A confirm with no audio at all ends the session right here, before any final transcript
      // could come (the store never shows its empty state): the talk is over, nothing is sent.
      if (dictation.getState().sessionsByTargetKey[SLIME_EAR_TARGET] === undefined) {
        earTalk.dictationEndedWithoutFinal();
      }
    },
    cancelDictation: () => dictation.cancel(SLIME_EAR_TARGET),
    subscribePartials: (listener) => subscribeSlimeTranscripts({ onPartial: listener }),
    subscribeVolume: (listener) => {
      // The level of the ear's own dictation, published while it records and zero once it is
      // gone: the second word signal, for an engine that streams no partials.
      let last = -1;
      return dictation.subscribe(() => {
        const volume = selectDictation(dictation.getState(), SLIME_EAR_TARGET).volume;
        if (volume !== last) {
          last = volume;
          listener(volume);
        }
      });
    },
    send: (text, serverId) => ear.deliverSpokenOrder(text, serverId),
    stopReading,
    onState: () => {},
    now: Date.now,
    setTimer: (callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      return {
        cancel: () => {
          clearTimeout(timer);
        },
      };
    },
    clearTimer: (timer) => {
      timer.cancel();
    },
  };
  const earTalk = new TalkController(earTalkDeps);

  const wakeWindow: EarWakeWindow = {
    openUntil: 0,
    open(at) {
      this.openUntil = at + WAKE_OPEN_MS;
    },
  };
  const otherDictationRunning = (): boolean =>
    // The microphone of the ear's own talk does not count: the capture it holds is the ear's.
    dictation.getState().activeCaptureTargetKey !== null && earTalk.getState() === "idle";

  ear = new EarController({
    talk: earTalk,
    send,
    applySpokenShortcut,
    onState: (state) => {
      slimeEarStateStore.setState({ ear: state });
    },
    now: Date.now,
    otherDictationRunning,
    subscribeReplies: options.subscribeReplies ?? subscribeAssistantReplies,
    window: wakeWindow,
    setTimer: (callback, delayMs) => {
      const timer = setTimeout(callback, delayMs);
      return {
        cancel: () => {
          clearTimeout(timer);
        },
      };
    },
    clearTimer: (timer) => {
      timer.cancel();
    },
  });

  // A final of the ear's own dictation is gated here and never reaches a composer or a draft; a
  // final of any other target passes untouched, whatever the order the filters registered in.
  registerFinalTranscriptFilter((text, targetKey) =>
    targetKey === SLIME_EAR_TARGET ? ear.filterFinal(text) : text,
  );

  // A dictation of the ear that ends without a final transcript ends its talk all the same, or
  // the ear would wait on a talk that never closes. A capture that failed breaks the
  // microphone: the ear stops, and the next show of the companion tries again. The session is
  // gone before its final is filtered, in the same turn: a session that vanishes closes nothing,
  // the statuses alone do.
  // True once the dictation of the ear's talk opened, until that talk ends.
  let earSessionSeen = false;
  dictation.subscribe(() => {
    const session = dictation.getState().sessionsByTargetKey[SLIME_EAR_TARGET];
    if (earTalk.getState() === "idle") {
      earSessionSeen = false;
    } else if (session !== undefined) {
      earSessionSeen = true;
    }
    const status = session?.status.kind;
    if (status === "empty") {
      earTalk.dictationEndedWithoutFinal();
    }
    if (status === "failed" && earTalk.getState() !== "idle") {
      earTalk.dictationEndedWithoutFinal();
      ear.dictationFailed();
    }
  });
  dictation.subscribeNotices((notice) => {
    // The interruption of a dictation names no target: it ends the talk of the ear only when the
    // dictation of the ear had opened and is gone, so a composer interrupted while the ear
    // listens leaves the ear alone.
    if (notice.kind === "interrupted") {
      if (
        earSessionSeen &&
        dictation.getState().sessionsByTargetKey[SLIME_EAR_TARGET] === undefined
      ) {
        earSessionSeen = false;
        earTalk.dictationEndedWithoutFinal();
      }
      return;
    }
    if (notice.kind === "microphone_busy") {
      // A dictation asked for the microphone while a talk of the ear held it: the ear lets it
      // go at once, and comes back when the way frees.
      ear.giveWay();
    }
  });

  return { controller: ear, talk: earTalk, dictation, otherDictationRunning };
}

let slimeEarInstance: SlimeEar | null = null;

/** The ear of this window, built on its first use and kept for the life of the window. */
export function slimeEar(): SlimeEar {
  slimeEarInstance ??= createSlimeEar();
  return slimeEarInstance;
}

/** Hands an ear of its own to a test, or null to build the real one again. */
export function setSlimeEarForTests(ear: SlimeEar | null): void {
  slimeEarInstance = ear;
}

/**
 * Lets a dictation that is not the ear's take the microphone: a talk of the button or of the
 * shortcut of the machine. The ear drops the talk it holds and its capture stops before the
 * other dictation asks, so the first press is never refused for a busy microphone; the ear
 * comes back on its own when the way frees. Nothing when no ear runs in this window.
 */
export async function releaseEarForAnotherDictation(): Promise<void> {
  const ear = slimeEarInstance;
  if (ear === null || slimeEarStateStore.getState().ear === "off") {
    return;
  }
  ear.controller.giveWay();
  await ear.dictation.cancel(SLIME_EAR_TARGET);
}
