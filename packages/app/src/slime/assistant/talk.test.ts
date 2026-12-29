import { DictationStreamError } from "@getpaseo/client";
import type { LocalCommandKind } from "@getpaseo/protocol/slime/local-commands";
import { describe, expect, it } from "vitest";
import {
  createDictationStoreHarness,
  type DictationStoreHarness,
} from "@/test-utils/dictation-store-harness";
import {
  createFakeDictationDaemon,
  type FakeDictationDaemon,
} from "@/test-utils/fake-dictation-daemon";
import { holdShortcutsRunner, LiveShortcutsRunner } from "../live-shortcuts-runner";
import { subscribeSlimeTranscripts } from "../slime-transcripts";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { createDeferred } from "@/test-utils/deferred";
import { applySpokenShortcutsToFinal } from "../use-slime-audio";
import { SLIME_TALK_TARGET, type TalkController, type TalkState } from "./talk-controller";
import { createSlimeTalk } from "./talk";

const PCM = new Uint8Array([1, 2, 3, 4]);

/** Waits until the predicate holds, the event loop turning while the wiring settles. */
async function waitsUntil(
  predicate: () => boolean,
  what: string,
  budgetSpins: number = 300,
): Promise<void> {
  for (let spins = 0; spins < budgetSpins; spins += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`the talk never ${what}`);
}

/** Waits until the talk reaches one of the states asked, and answers the one it reached. */
async function waitsFor(
  controller: TalkController,
  states: TalkState[],
  budgetSpins: number = 300,
): Promise<TalkState> {
  let state: TalkState = controller.getState();
  await waitsUntil(
    () => {
      state = controller.getState();
      return states.includes(state);
    },
    `reach ${states.join(" or ")}`,
    budgetSpins,
  );
  return state;
}

interface App {
  controller: TalkController;
  /** What the talk sent, with the host each order was heard on. */
  sent: Array<{ text: string; serverId: string }>;
  harness: DictationStoreHarness;
  daemon: FakeDictationDaemon;
}

function talkApp(daemon: FakeDictationDaemon): App {
  const harness = createDictationStoreHarness(daemon);
  const sent: Array<{ text: string; serverId: string }> = [];
  const controller = createSlimeTalk({
    dictation: harness.store,
    send: (text, serverId) => {
      sent.push({ text, serverId });
    },
  });
  return { controller, sent, harness, daemon };
}

/** Starts a press on the harness, and waits until its dictation is recording. */
async function startPress(app: App): Promise<void> {
  app.controller.startTalk({ serverId: "host", hold: false });
  await waitsUntil(
    () => app.harness.store.getState().sessionsByTargetKey[SLIME_TALK_TARGET] !== undefined,
    "open its dictation",
  );
}

describe("the talk of this window, on the dictations of the app", () => {
  it("the final of a talk goes to the order, and to no draft; a later final passes through", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({
        dictationId,
        text: "check the nightly run",
      }),
    });
    const app = talkApp(daemon);
    await startPress(app);
    app.harness.microphone.emitPcm(PCM);
    app.controller.endTalk();
    expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
    // The order carries the host it was heard on, and no draft ever saw the text: the talk's
    // target has no composer, and the filter the wiring registered took the final whole.
    expect(app.sent).toEqual([{ text: "check the nightly run", serverId: "host" }]);
    expect(app.harness.drafts.has(SLIME_TALK_TARGET)).toBe(false);

    // A dictation of another target, recorded after the talk, delivers as transcribed: the
    // filter is a pass-through while no talk runs.
    await app.harness.record("A", PCM, true);
    expect(app.harness.drafts.get("A")).toBe("check the nightly run");
    expect(app.sent).toHaveLength(1);
    expect(app.controller.getState()).toBe("idle");
  });

  it("a dictation that ends empty returns the talk to idle, and sends nothing", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({ dictationId, text: "" }),
    });
    const app = talkApp(daemon);
    await startPress(app);
    app.harness.microphone.emitPcm(PCM);
    app.controller.endTalk();
    expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
    expect(app.sent).toEqual([]);
    expect(app.harness.drafts.has(SLIME_TALK_TARGET)).toBe(false);
  });

  it("a dictation that fails returns the talk to idle, and sends nothing", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async () => {
        throw new DictationStreamError("the host refused the transcription", {
          retryable: false,
        });
      },
    });
    const app = talkApp(daemon);
    await startPress(app);
    app.harness.microphone.emitPcm(PCM);
    app.controller.endTalk();
    expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
    expect(app.sent).toEqual([]);
  });

  it("a confirm with no audio at all returns the talk to idle, and sends nothing", async () => {
    const daemon = createFakeDictationDaemon();
    const app = talkApp(daemon);
    await startPress(app);
    // No word was ever captured: the confirm ends the session here, before any final transcript
    // could come (the store never shows its empty state). The wiring answers for it.
    app.controller.endTalk();
    expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
    expect(app.sent).toEqual([]);
    expect(app.harness.drafts.has(SLIME_TALK_TARGET)).toBe(false);
  });

  it("an interruption of the microphone returns the talk to idle, and sends nothing", async () => {
    const daemon = createFakeDictationDaemon();
    const app = talkApp(daemon);
    await startPress(app);
    app.harness.microphone.triggerInterruption();
    expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
    expect(app.sent).toEqual([]);
  });

  it(
    "a silent press confirms itself at the quiet net, and ends on the empty answer",
    { timeout: 15_000 },
    async () => {
      const daemon = createFakeDictationDaemon({
        finishDictationStream: async (dictationId) => ({ dictationId, text: "" }),
      });
      const app = talkApp(daemon);
      await startPress(app);
      // No word was ever heard and no release ever came: the quiet net of the press confirms
      // it five seconds after the dictation opened, and the daemon's empty answer ends it.
      expect(await waitsFor(app.controller, ["idle"], 1200)).toBe("idle");
      expect(app.sent).toEqual([]);
      expect(app.harness.drafts.has(SLIME_TALK_TARGET)).toBe(false);
    },
  );

  it("the level of the microphone alone ends a press, with no partial at all", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({ dictationId, text: "" }),
    });
    const app = talkApp(daemon);
    await startPress(app);
    // The level of the dictation store reaches the controller through the wiring: the silence
    // is armed by it, and the press confirms without a single partial on the wire.
    app.harness.microphone.emitVolume(0.5);
    // A second into the press the level has armed the silence and nothing else has happened:
    // no partial came, and the quiet net alone would not fire before its five seconds.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(app.controller.getState()).toBe("listening");
    // The silence the level armed confirms the press, and the empty answer ends it. The budget
    // stays under the quiet net's five seconds: only the silence armed by the level can reach
    // idle this fast.
    expect(await waitsFor(app.controller, ["idle"], 250)).toBe("idle");
    expect(app.sent).toEqual([]);
    expect(app.harness.drafts.has(SLIME_TALK_TARGET)).toBe(false);
  });

  /**
   * The shortcuts of the test, mounted the way the wiring mounts them: the runner held for the
   * surfaces, and a filter that runs every final of the other dictations through it.
   */
  function holdShortcuts(): { commands: LocalCommandKind[]; unregister: () => void } {
    const commands: LocalCommandKind[] = [];
    const runner = new LiveShortcutsRunner({
      isEnabled: () => true,
      now: Date.now,
      schedule: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        return () => {
          clearTimeout(timer);
        };
      },
      subscribePartials: (listener) => subscribeSlimeTranscripts({ onPartial: listener }),
      onCommand: (kind) => {
        commands.push(kind);
      },
    });
    holdShortcutsRunner({ runner, isEcho: () => false });
    const unregisterFilter = registerFinalTranscriptFilter((text, targetKey) =>
      applySpokenShortcutsToFinal(runner, () => false, text, targetKey),
    );
    return {
      commands,
      unregister: () => {
        unregisterFilter();
        holdShortcutsRunner(null);
        runner.dispose();
      },
    };
  }

  it("the talk's final runs its shortcuts when its filter registered first", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({
        dictationId,
        text: "Cache le slime",
      }),
    });
    const app = talkApp(daemon);
    // The talk's filter registered first: the shortcuts' filter joins after it.
    const shortcuts = holdShortcuts();
    try {
      await startPress(app);
      app.harness.microphone.emitPcm(PCM);
      app.controller.endTalk();
      expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
      // The final is a phrase of the table: it ran as a shortcut, and the talk sent nothing,
      // wrote nothing: a phrase is never an order.
      expect(shortcuts.commands).toEqual(["slime_hide"]);
      expect(app.sent).toEqual([]);
      expect(app.harness.drafts.has(SLIME_TALK_TARGET)).toBe(false);
      // A composer's final runs through the shortcuts' filter, after the talk's passed it
      // through: the phrase is stripped for the composer too.
      await app.harness.record("B", PCM, true);
      expect(shortcuts.commands).toEqual(["slime_hide", "slime_hide"]);
      expect(app.harness.drafts.has("B")).toBe(false);
    } finally {
      shortcuts.unregister();
    }
  });

  it("the talk's final runs its shortcuts when the shortcuts' filter registered first", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({
        dictationId,
        text: "Cache le slime",
      }),
    });
    // The shortcuts' filter registered before the talk's: the same finals, the same outcomes.
    const shortcuts = holdShortcuts();
    const app = talkApp(daemon);
    try {
      await startPress(app);
      app.harness.microphone.emitPcm(PCM);
      app.controller.endTalk();
      expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
      expect(shortcuts.commands).toEqual(["slime_hide"]);
      expect(app.sent).toEqual([]);
      expect(app.harness.drafts.has(SLIME_TALK_TARGET)).toBe(false);
      await app.harness.record("B", PCM, true);
      expect(shortcuts.commands).toEqual(["slime_hide", "slime_hide"]);
      expect(app.harness.drafts.has("B")).toBe(false);
    } finally {
      shortcuts.unregister();
    }
  });

  it("a composer's final that lands during a talk reaches the composer, and the talk goes on", async () => {
    // The first answer of the engine is held, so a composer's final is in flight while the
    // talk begins; the answers after it are the talk's own.
    const composerFinal = createDeferred<{ dictationId: string; text: string }>();
    let finishes = 0;
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => {
        finishes += 1;
        if (finishes === 1) {
          return await composerFinal.promise;
        }
        return { dictationId, text: "the slime order" };
      },
    });
    const app = talkApp(daemon);
    // A composer dictation confirms first, its final still on the wire.
    await app.harness.store.start(app.harness.input("A"));
    app.harness.microphone.emitPcm(PCM);
    const confirming = app.harness.store.confirm("A", { autoSend: true });
    await startPress(app);
    expect(app.controller.getState()).toBe("listening");

    // The composer's answer lands while the talk listens: it reaches the composer's draft,
    // never the order, and the talk goes on listening, its own dictation untouched.
    composerFinal.resolve({ dictationId: "whatever", text: "the composer order" });
    await confirming;
    await waitsUntil(
      () => app.harness.drafts.get("A") === "the composer order",
      "deliver the composer's final to its draft",
    );
    expect(app.sent).toEqual([]);
    expect(app.controller.getState()).toBe("listening");

    // The talk's own final then lands as the talk's order, on the host it was heard on.
    app.harness.microphone.emitPcm(PCM);
    app.controller.endTalk();
    expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
    expect(app.sent).toEqual([{ text: "the slime order", serverId: "host" }]);
    expect(app.harness.drafts.has(SLIME_TALK_TARGET)).toBe(false);
  });

  it("a composer's confirm failing while a talk begins leaves the talk alone", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({ dictationId, text: "" }),
    });
    const app = talkApp(daemon);
    // A composer dictation whose confirm fails at the stop of its microphone: the failure is
    // announced as an interruption of the microphone, and its session stays for its audio.
    app.harness.microphone.setNextStop(() => {
      throw new Error("the stop of the microphone failed");
    });
    await app.harness.store.start(app.harness.input("A"));
    app.harness.microphone.emitPcm(PCM);
    await app.harness.store.confirm("A", { autoSend: true });
    expect(app.harness.store.getState().sessionsByTargetKey.A).toBeDefined();

    // The talk begins after that: the composer's interruption is not its own, and must not
    // end it before its dictation even opened.
    await startPress(app);
    expect(app.controller.getState()).toBe("listening");
    app.controller.endTalk();
    expect(await waitsFor(app.controller, ["idle"])).toBe("idle");
    expect(app.sent).toEqual([]);
  });
});
