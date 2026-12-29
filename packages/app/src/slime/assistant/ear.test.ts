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
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { holdShortcutsRunner, LiveShortcutsRunner } from "../live-shortcuts-runner";
import { subscribeSlimeTranscripts } from "../slime-transcripts";
import { applySpokenShortcutsToFinal } from "../use-slime-audio";
import {
  createSlimeEar,
  releaseEarForAnotherDictation,
  setSlimeEarForTests,
  type SlimeEar,
} from "./ear";
import { SLIME_EAR_TARGET } from "./ear-controller";

const PCM = new Uint8Array([1, 2, 3, 4]);

/** Waits until the predicate holds, the event loop turning while the wiring settles. */
async function waitsUntil(predicate: () => boolean, what: string): Promise<void> {
  for (let spins = 0; spins < 300; spins += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`the ear never ${what}`);
}

interface App {
  ear: SlimeEar;
  /** What the ear sent, with the host each order was heard on. */
  sent: Array<{ text: string; serverId: string }>;
  harness: DictationStoreHarness;
  daemon: FakeDictationDaemon;
  /** The text the next dictation stream finishes with. */
  setFinalText: (text: string) => void;
}

function earApp(applySpokenShortcut?: (order: string) => string): App {
  let finalText = "";
  const daemon = createFakeDictationDaemon({
    finishDictationStream: async (dictationId) => ({ dictationId, text: finalText }),
  });
  const harness = createDictationStoreHarness(daemon);
  const sent: Array<{ text: string; serverId: string }> = [];
  const ear = createSlimeEar({
    dictation: harness.store,
    send: (order, serverId) => {
      sent.push({ text: order, serverId });
    },
    applySpokenShortcut,
    subscribeReplies: () => () => {},
  });
  return {
    ear,
    sent,
    harness,
    daemon,
    setFinalText: (text) => {
      finalText = text;
    },
  };
}

/** Opens the dictation of the ear and waits until it records. */
async function openEar(app: App): Promise<void> {
  app.ear.controller.startEar({ serverId: "host" });
  await waitsUntil(
    () => app.harness.store.getState().sessionsByTargetKey[SLIME_EAR_TARGET] !== undefined,
    "open its dictation",
  );
}

/** Ends the talk of the ear on the final the daemon answers. */
async function finishTalk(app: App): Promise<void> {
  app.harness.microphone.emitPcm(PCM);
  app.ear.talk.endTalk();
  await waitsUntil(() => app.ear.talk.getState() === "idle", "end its talk");
}

/**
 * The spoken shortcuts of a window, mounted the way the wiring mounts them: the runner held for
 * the surfaces, and a filter that runs the finals of the other dictations through it.
 */
function mountShortcuts(): {
  commands: LocalCommandKind[];
  runner: LiveShortcutsRunner;
  unmount: () => void;
} {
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
    runner,
    unmount: () => {
      unregisterFilter();
      holdShortcutsRunner(null);
      runner.dispose();
    },
  };
}

describe("the ear of this window, on the dictations of the app", () => {
  it("a final of another target during a talk of the ear is neither gated nor sent, and leaves the ear running", async () => {
    const app = earApp();
    // A dictation of another target is confirmed first: its microphone is let go, and its final
    // transcript is still on its way when the ear opens.
    app.setFinalText("a word for a composer");
    await app.harness.record("A", PCM);
    await waitsUntil(
      () => app.harness.store.getState().activeCaptureTargetKey === null,
      "release the microphone",
    );
    await openEar(app);
    // The foreign final lands while the talk of the ear listens: it reaches its own draft, and
    // nothing was sent for it.
    await waitsUntil(
      () => app.harness.drafts.get("A") === "a word for a composer",
      "deliver the foreign final",
    );
    expect(app.sent).toEqual([]);
    expect(app.ear.talk.getState()).toBe("listening");
    // The ear's own final still wakes and sends: the round goes on.
    app.setFinalText("hey slime, lance les tests");
    await finishTalk(app);
    expect(app.sent).toEqual([{ text: "lance les tests", serverId: "host" }]);
    expect(app.harness.drafts.has(SLIME_EAR_TARGET)).toBe(false);
    app.ear.controller.stopEar();
  });

  it("the final of the ear goes through the gate: a wake sends the order, to no draft", async () => {
    const app = earApp();
    app.setFinalText("hey slime, lance les tests");
    await openEar(app);
    await finishTalk(app);
    expect(app.sent).toEqual([{ text: "lance les tests", serverId: "host" }]);
    // The gate took the final whole: no draft of the target of the ear ever saw the text.
    expect(app.harness.drafts.has(SLIME_EAR_TARGET)).toBe(false);
    app.ear.controller.stopEar();
  });

  it("a final without the phrase while the window is closed is dropped, to no draft", async () => {
    const app = earApp();
    app.setFinalText("check the nightly run");
    await openEar(app);
    await finishTalk(app);
    expect(app.sent).toEqual([]);
    expect(app.harness.drafts.has(SLIME_EAR_TARGET)).toBe(false);
    app.ear.controller.stopEar();
  });

  it("the ear starts again after its talk ends, and opens the next dictation on its target", async () => {
    const app = earApp();
    app.setFinalText("hey slime");
    app.ear.controller.startEar({ serverId: "host" });
    await waitsUntil(() => app.daemon.started.length === 1, "open its first dictation");
    await finishTalk(app);
    expect(app.sent).toEqual([]);
    // The ear rests and starts again: a second dictation opens on the target of the ear.
    await waitsUntil(() => app.daemon.started.length === 2, "open its next dictation");
    app.ear.controller.stopEar();
    await waitsUntil(
      () => app.harness.store.getState().sessionsByTargetKey[SLIME_EAR_TARGET] === undefined,
      "drop the dictation it was holding",
    );
  });

  it("a spoken shortcut said without the wake word runs nothing: the gate drops it first", async () => {
    const shortcuts = mountShortcuts();
    const app = earApp((order) => shortcuts.runner.applyFinal(order));
    try {
      app.setFinalText("Cache le slime");
      await openEar(app);
      await finishTalk(app);
      // The filter of the shortcuts left the final of the ear whole; the gate dropped it.
      expect(shortcuts.commands).toEqual([]);
      expect(app.sent).toEqual([]);
      expect(app.harness.drafts.has(SLIME_EAR_TARGET)).toBe(false);
    } finally {
      app.ear.controller.stopEar();
      shortcuts.unmount();
    }
  });

  it("a spoken shortcut said after the wake word runs once, and nothing is sent", async () => {
    const shortcuts = mountShortcuts();
    const app = earApp((order) => shortcuts.runner.applyFinal(order));
    try {
      app.setFinalText("Hé Slime, cache le slime");
      await openEar(app);
      await finishTalk(app);
      expect(shortcuts.commands).toEqual(["slime_hide"]);
      expect(app.sent).toEqual([]);
      expect(app.harness.drafts.has(SLIME_EAR_TARGET)).toBe(false);
    } finally {
      app.ear.controller.stopEar();
      shortcuts.unmount();
    }
  });

  it("a talk of the button takes the microphone from the ear, which comes back after it", async () => {
    const app = earApp();
    setSlimeEarForTests(app.ear);
    try {
      app.ear.controller.startEar({ serverId: "host" });
      await waitsUntil(() => app.daemon.started.length === 1, "open its first dictation");
      // What the talk does before it asks for the microphone.
      await releaseEarForAnotherDictation();
      await waitsUntil(
        () => app.harness.store.getState().activeCaptureTargetKey === null,
        "release the microphone",
      );
      // Nothing else took the microphone: the ear comes back on its own.
      await waitsUntil(() => app.daemon.started.length === 2, "open its dictation again");
    } finally {
      app.ear.controller.stopEar();
      setSlimeEarForTests(null);
    }
  });
});
