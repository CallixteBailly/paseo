import { describe, expect, it } from "vitest";
import { LiveShortcutTracker } from "@getpaseo/protocol/slime/live-shortcuts";
import type { LocalCommandKind } from "@getpaseo/protocol/slime/local-commands";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { createDictationStoreHarness } from "@/test-utils/dictation-store-harness";
import { createFakeDictationDaemon } from "@/test-utils/fake-dictation-daemon";

const PCM = new Uint8Array([1, 2, 3, 4]);

/** The filter the spoken shortcuts register: run what is due, deliver only the remainder. */
function registerShortcutFilter(
  commands: LocalCommandKind[],
  tracker: LiveShortcutTracker = new LiveShortcutTracker(),
): () => void {
  return registerFinalTranscriptFilter((text) => {
    const decision = tracker.onFinal(text, Date.now());
    if (decision.run) commands.push(decision.run.kind);
    return decision.remainder;
  });
}

describe("the filter of a final transcript", () => {
  it("a final that is only a phrase stops the agent and delivers an empty order", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({ dictationId, text: "Arrête" }),
    });
    const harness = createDictationStoreHarness(daemon);
    const commands: LocalCommandKind[] = [];
    const unregister = registerShortcutFilter(commands);
    try {
      // autoSend: the order would reach the agent, if it were not stripped.
      await harness.record("A", PCM, true);
      expect(commands).toEqual(["stop_agent"]);
      expect(harness.drafts.get("A")).toBe("");
    } finally {
      unregister();
    }
  });

  it("an order that carries a phrase and more delivers the remainder", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({
        dictationId,
        text: "Stop the server please",
      }),
    });
    const harness = createDictationStoreHarness(daemon);
    const commands: LocalCommandKind[] = [];
    // While it was still spoken, "stop" already ran: the live path of the partials.
    const tracker = new LiveShortcutTracker();
    tracker.onPartial("Stop", 0);
    expect(tracker.onTick(600).run?.kind).toBe("stop_agent");
    const unregister = registerShortcutFilter(commands, tracker);
    try {
      await harness.record("A", PCM, true);
      // The stop already ran on the partial: the final adds no second run.
      expect(commands).toEqual([]);
      expect(harness.drafts.get("A")).toBe("the server");
    } finally {
      unregister();
    }
  });

  it("with no filter registered the transcript is delivered as transcribed", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({ dictationId, text: "Arrête" }),
    });
    const harness = createDictationStoreHarness(daemon);
    await harness.record("A", PCM, true);
    expect(harness.drafts.get("A")).toBe("Arrête");
  });
});
