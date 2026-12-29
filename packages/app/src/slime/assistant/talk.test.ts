import { DictationStreamError } from "@getpaseo/client";
import { describe, expect, it } from "vitest";
import {
  createDictationStoreHarness,
  type DictationStoreHarness,
} from "@/test-utils/dictation-store-harness";
import {
  createFakeDictationDaemon,
  type FakeDictationDaemon,
} from "@/test-utils/fake-dictation-daemon";
import { SLIME_TALK_TARGET, type TalkController, type TalkState } from "./talk-controller";
import { createSlimeTalk } from "./talk";

const PCM = new Uint8Array([1, 2, 3, 4]);

/** Waits until the predicate holds, the event loop turning while the wiring settles. */
async function waitsUntil(predicate: () => boolean, what: string): Promise<void> {
  for (let spins = 0; spins < 300; spins += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`the talk never ${what}`);
}

/** Waits until the talk reaches one of the states asked, and answers the one it reached. */
async function waitsFor(controller: TalkController, states: TalkState[]): Promise<TalkState> {
  let state: TalkState = controller.getState();
  await waitsUntil(
    () => {
      state = controller.getState();
      return states.includes(state);
    },
    `reach ${states.join(" or ")}`,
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
});
