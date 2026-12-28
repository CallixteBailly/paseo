import { describe, expect, it } from "vitest";
import { LiveShortcutTracker } from "@getpaseo/protocol/slime/live-shortcuts";
import type { LocalCommandKind } from "@getpaseo/protocol/slime/local-commands";
import { registerFinalTranscriptFilter } from "@/dictation/session";
import { createDictationStoreHarness } from "@/test-utils/dictation-store-harness";
import { createFakeDictationDaemon } from "@/test-utils/fake-dictation-daemon";
import { forgetSpokenReplies, noteSpokenReply, recentSpokenReplies } from "@/slime/speak";
import { isEchoOfRecentReply } from "@/slime/echo";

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
      // Stripped blank, the order delivers nothing at all: no draft entry, no notice.
      expect(harness.drafts.has("A")).toBe(false);
      expect(harness.notices).toEqual([]);
    } finally {
      unregister();
    }
  });

  it("hide the Slime inside a longer order keeps the filter alive: the remainder alone is delivered", async () => {
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({
        dictationId,
        text: "Hide the slime then do X",
      }),
    });
    const harness = createDictationStoreHarness(daemon);
    const commands: LocalCommandKind[] = [];
    // While the order was still spoken, "hide the slime" already ran and the Slime went away; the
    // filter stays registered, so the rest of the order is what is delivered.
    const tracker = new LiveShortcutTracker();
    tracker.onPartial("Hide the slime", 0);
    expect(tracker.onTick(600).run?.kind).toBe("slime_hide");
    const unregister = registerFinalTranscriptFilter((text) => {
      const decision = tracker.onFinal(text, Date.now());
      if (decision.run) commands.push(decision.run.kind);
      return decision.remainder;
    });
    try {
      await harness.record("A", PCM, true);
      expect(commands).toEqual([]);
      expect(harness.drafts.get("A")).toBe("then do x");
    } finally {
      unregister();
    }
  });

  it("a final that echoes a reply read aloud is dropped", async () => {
    const reply = "The review is finished, the findings are fixed, and the branch is ready.";
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({ dictationId, text: reply }),
    });
    const harness = createDictationStoreHarness(daemon);
    forgetSpokenReplies();
    noteSpokenReply(reply, Date.now());
    const commands: LocalCommandKind[] = [];
    const tracker = new LiveShortcutTracker();
    const unregister = registerFinalTranscriptFilter((text) => {
      // The filter of the wiring: an echo forgets the dictation and delivers nothing.
      if (isEchoOfRecentReply(text, recentSpokenReplies(), Date.now())) {
        tracker.reset();
        return "";
      }
      const decision = tracker.onFinal(text, Date.now());
      if (decision.run) commands.push(decision.run.kind);
      return decision.remainder;
    });
    try {
      await harness.record("A", PCM, true);
      expect(commands).toEqual([]);
      expect(harness.drafts.has("A")).toBe(false);
    } finally {
      unregister();
      forgetSpokenReplies();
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
