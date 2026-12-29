import { dictationStore, type DictationTarget } from "@/dictation";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { stopReading } from "../quick-view-reading";
import { subscribeSlimeTranscripts } from "../slime-transcripts";
import { SLIME_TALK_TARGET, TalkController } from "./talk-controller";
import { sendTalkOrder } from "./talk-order";

/**
 * The talk of this window: one controller, built once on the app's own pieces. The microphone
 * button of the quick view, the entries of the companion and the global shortcut of the desktop
 * all drive it, so the Slime of a window carries one talk at a time and a final transcript is
 * taken once.
 */

/** The first host of this window, read at the moment the talk needs one. */
export function activeServerId(): string | undefined {
  return getHostRuntimeStore().getHosts()[0]?.serverId;
}

/** Opens the dictation of the talk, answering why the microphone did not open, or null. */
async function startTalkDictation(target: DictationTarget) {
  // A talk that ended empty or failed leaves its session for a retry no talk UI offers: it is
  // dropped here, so the next talk starts clean.
  await dictationStore.cancel(target.key);
  const serverId = activeServerId();
  if (serverId === undefined) {
    return "startFailed" as const;
  }
  const failure = await dictationStore.start({ target, serverId, muteOutput: true });
  if (failure !== null) {
    return failure;
  }
  // The store also answers null when it refused the start (another dictation holds the
  // microphone): no session appeared, and the talk must know the microphone never opened.
  if (dictationStore.getState().sessionsByTargetKey[target.key] === undefined) {
    return "startFailed" as const;
  }
  return null;
}

/** A talk controller on the app's own dictation, partials, reading and order. */
export function createSlimeTalk(): TalkController {
  const controller = new TalkController({
    startDictation: (target) => startTalkDictation(target),
    confirmDictation: (target) => dictationStore.confirm(target.key, { autoSend: true }),
    cancelDictation: (target) => dictationStore.cancel(target.key),
    subscribePartials: (listener) => subscribeSlimeTranscripts({ onPartial: listener }),
    send: (text) => {
      const serverId = activeServerId();
      if (serverId !== undefined) {
        sendTalkOrder({ serverId, text });
      }
    },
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
  });
  // The final transcript of the talk's dictation reaches the controller through this filter: the
  // spoken shortcuts registered theirs when the widget mounted, so a phrase they ran has already
  // come off the order. The talk takes only the finals of its own dictations, and takes them
  // whole: what is left goes to the order, never to a draft or a composer.
  registerFinalTranscriptFilter((text) => (controller.deliverFinal(text) ? "" : text));
  // A dictation that ends without a final transcript (it heard nothing, or it failed) ends its
  // talk all the same, or the next talk would be refused while nothing runs.
  dictationStore.subscribe(() => {
    const status = dictationStore.getState().sessionsByTargetKey[SLIME_TALK_TARGET]?.status.kind;
    if (status === "empty" || status === "failed") {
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
