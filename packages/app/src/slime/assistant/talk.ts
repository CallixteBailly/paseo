import {
  dictationStore,
  selectDictation,
  type DictationStore,
  type DictationTarget,
} from "@/dictation";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { mountedShortcutsRunner } from "../live-shortcuts-runner";
import { stopReading } from "../quick-view-reading";
import { subscribeSlimeTranscripts } from "../slime-transcripts";
import { releaseEarForAnotherDictation } from "./ear";
import { SLIME_TALK_TARGET, TalkController, type TalkControllerDeps } from "./talk-controller";
import { sendTalkOrder } from "./talk-order";

/**
 * The talk of this window: one controller, built once on the app's own pieces. The microphone
 * button of the quick view, the entries of the companion and the global shortcut of the desktop
 * all drive it, so the Slime of a window carries one talk at a time and a final transcript is
 * taken once.
 */

/** What a test may hand to the talk of this window instead of the app's own pieces. */
export interface SlimeTalkOptions {
  /** The dictations of this window: the singleton, unless a test hands a harness store. */
  dictation?: DictationStore;
  /** Where orders go: the staging of the quick view, unless a test records them. */
  send?: (text: string, serverId: string) => void;
}

/** Opens the dictation of the talk, answering why the microphone did not open, or null. */
async function startTalkDictation(
  dictation: DictationStore,
  target: DictationTarget,
  serverId: string,
) {
  // A talk that ended empty or failed leaves its session for a retry no talk UI offers: it is
  // dropped here, so the next talk starts clean. The ear of the wake word lets the microphone go
  // first, when it holds it.
  await releaseEarForAnotherDictation();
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

/** A talk controller on the app's own dictation, partials, level, reading and order. */
export function createSlimeTalk(options: SlimeTalkOptions = {}): TalkController {
  const dictation = options.dictation ?? dictationStore;
  const send = options.send ?? ((text, serverId) => sendTalkOrder({ serverId, text }));
  let controller: TalkController;
  const deps: TalkControllerDeps = {
    startDictation: (target, serverId) => startTalkDictation(dictation, target, serverId),
    confirmDictation: async (target) => {
      await dictation.confirm(target.key, { autoSend: true });
      // A confirm with no audio at all ends the session right here, before any final transcript
      // could come (the store never shows its empty state): the talk is over, nothing is sent.
      if (dictation.getState().sessionsByTargetKey[target.key] === undefined) {
        controller.dictationEndedWithoutFinal();
      }
    },
    cancelDictation: (target) => dictation.cancel(target.key),
    subscribePartials: (listener) => subscribeSlimeTranscripts({ onPartial: listener }),
    subscribeVolume: (listener) => {
      // The level of the talk's own dictation, published while it records and zero once it is
      // gone: the second word signal, for an engine that streams no partials.
      let last = -1;
      return dictation.subscribe(() => {
        const volume = selectDictation(dictation.getState(), SLIME_TALK_TARGET).volume;
        if (volume !== last) {
          last = volume;
          listener(volume);
        }
      });
    },
    send,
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
  controller = new TalkController(deps);
  // The final transcript of the talk's dictation reaches the controller through this filter,
  // and the spoken shortcuts are applied here, inside it: the setting toggled off and on
  // mid-session re-registers their filter after this one, and whether a phrase is stripped
  // must never depend on the order the filters registered in. The talk takes only the finals
  // of its own dictation: a final of another target that lands while a talk is in flight (a
  // composer's, with the engine still answering) is not the order, and reaches its composer
  // untouched.
  registerFinalTranscriptFilter((text, targetKey) => {
    if (targetKey !== SLIME_TALK_TARGET) {
      return text;
    }
    const shortcuts = mountedShortcutsRunner();
    if (shortcuts === null) {
      return controller.deliverFinal(text) ? "" : text;
    }
    // An echo of a reply that was read aloud in this window delivers nothing and forgets the
    // dictation, the way their filter does for the dictations of the composers.
    let remainder: string;
    if (shortcuts.isEcho(text)) {
      shortcuts.runner.reset();
      remainder = "";
    } else {
      remainder = shortcuts.runner.applyFinal(text);
    }
    return controller.deliverFinal(remainder) ? "" : remainder;
  });
  // A dictation that ends without a final transcript ends its talk all the same, or the next
  // talk would be refused while nothing runs. The store shows it empty or failed. An
  // interruption of the microphone arrives as a notice that names no target, so it ends the
  // talk only when the talk's own dictation had opened and is gone: a composer's interruption
  // while a talk holds or finalizes the microphone must not end the talk early.
  let talkSessionSeen = false;
  dictation.subscribe(() => {
    if (controller.getState() === "idle") {
      talkSessionSeen = false;
    }
    const session = dictation.getState().sessionsByTargetKey[SLIME_TALK_TARGET];
    if (session === undefined) {
      return;
    }
    talkSessionSeen = true;
    const status = session.status.kind;
    if (status === "empty" || status === "failed") {
      controller.dictationEndedWithoutFinal();
    }
  });
  dictation.subscribeNotices((notice) => {
    if (controller.getState() === "idle") {
      talkSessionSeen = false;
    }
    if (
      notice.kind === "interrupted" &&
      talkSessionSeen &&
      dictation.getState().sessionsByTargetKey[SLIME_TALK_TARGET] === undefined
    ) {
      controller.dictationEndedWithoutFinal();
    }
  });
  return controller;
}

let slimeTalkInstance: TalkController | null = null;

/** The talk of this window, built on its first use and kept for the life of the window. */
export function slimeTalk(): TalkController {
  slimeTalkInstance ??= createSlimeTalk();
  return slimeTalkInstance;
}

/**
 * Hands a talk of its own to a test, or null to build the real one again. The next `slimeTalk()`
 * takes it, so a test drives the talk of the stage without touching the dictation of the app.
 */
export function setSlimeTalkForTests(controller: TalkController | null): void {
  slimeTalkInstance = controller;
}
