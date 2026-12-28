import { afterEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { subscribeAssistantReplies, subscribeSlimeTranscripts } from "./slime-transcripts";

/** A host client whose raw messages a test emits by hand. */
function fakeClient() {
  const listeners = new Set<(message: never) => void>();
  return {
    released: 0,
    subscribeRawMessages(listener: (message: never) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        this.released += 1;
      };
    },
    emit(message: unknown) {
      for (const listener of listeners) {
        listener(message as never);
      }
    },
    count(): number {
      return listeners.size;
    },
  };
}

function clientA(): ReturnType<typeof fakeClient> {
  return fakeClient();
}

function setSession(serverId: string, client: unknown, hydrated = true): void {
  const sessions = {
    [serverId]: {
      serverId,
      client,
      hasHydratedAgents: hydrated,
      agents: new Map(),
      agentDetails: new Map(),
    },
  };
  useSessionStore.setState({ sessions: sessions as never });
}

function agentStream(payload: Record<string, unknown>): unknown {
  return { type: "agent_stream", payload };
}

function timelineItem(item: Record<string, unknown>, turnId?: string): unknown {
  return agentStream({
    agentId: "a1",
    event: {
      type: "timeline",
      provider: "claude",
      item,
      ...(turnId === undefined ? {} : { turnId }),
    },
  });
}

function turnEnd(kind: "turn_completed" | "turn_failed" | "turn_canceled"): unknown {
  return agentStream({ agentId: "a1", event: { type: kind, provider: "claude" } });
}

function partial(dictationId: string, text: string): unknown {
  return { type: "dictation_stream_partial", payload: { dictationId, text } };
}

// The store is global: every test starts from an empty replica.
afterEach(() => {
  useSessionStore.setState({ sessions: {} });
});

describe("what the Slime hears on the wire", () => {
  it("the partials of the dictation carry their dictation id", () => {
    const client = clientA();
    setSession("srv", client);
    const partials: Array<{ text: string; dictationId: string }> = [];
    const unsubscribe = subscribeSlimeTranscripts({
      onPartial: (text, dictationId) => partials.push({ text, dictationId }),
    });
    client.emit(partial("d1", "arrête"));
    client.emit(partial("d1", "arrête tout"));
    expect(partials).toEqual([
      { text: "arrête", dictationId: "d1" },
      { text: "arrête tout", dictationId: "d1" },
    ]);
    unsubscribe();
  });

  it("a client replaced by a reconnection is released and the new one is read", () => {
    const first = clientA();
    setSession("srv", first);
    const unsubscribe = subscribeSlimeTranscripts({ onPartial: () => {} });
    expect(first.count()).toBe(1);
    // The store replaces the client: the old subscription is released, the new one reads.
    const second = clientA();
    setSession("srv", second);
    expect(first.released).toBe(1);
    expect(second.count()).toBe(1);
    unsubscribe();
    expect(second.released).toBe(1);
  });

  it("three chunks then the end of the turn give one reply, whole", () => {
    const client = clientA();
    setSession("srv", client);
    const replies: string[] = [];
    const unsubscribe = subscribeAssistantReplies({ onReply: (text) => replies.push(text) });
    // The chunks of one reply share their turn and their message id.
    client.emit(
      timelineItem({ type: "assistant_message", text: "The work is ", messageId: "m1" }, "t1"),
    );
    client.emit(
      timelineItem(
        { type: "assistant_message", text: "done, the tests pass,", messageId: "m1" },
        "t1",
      ),
    );
    client.emit(
      timelineItem(
        { type: "assistant_message", text: " and the branch is clean.", messageId: "m1" },
        "t1",
      ),
    );
    expect(replies).toEqual([]);
    client.emit(turnEnd("turn_completed"));
    expect(replies).toEqual(["The work is done, the tests pass, and the branch is clean."]);
    // The end of the turn hands the reply over once.
    client.emit(turnEnd("turn_completed"));
    expect(replies).toHaveLength(1);
    unsubscribe();
  });

  it("a chunk of another turn starts a new reply, and a failed turn still speaks", () => {
    const client = clientA();
    setSession("srv", client);
    const replies: string[] = [];
    const unsubscribe = subscribeAssistantReplies({ onReply: (text) => replies.push(text) });
    client.emit(timelineItem({ type: "assistant_message", text: "First." }, "t1"));
    client.emit(turnEnd("turn_completed"));
    expect(replies).toEqual(["First."]);
    client.emit(timelineItem({ type: "assistant_message", text: "Second." }, "t2"));
    client.emit(turnEnd("turn_failed"));
    expect(replies).toEqual(["First.", "Second."]);
    unsubscribe();
  });

  it("a turn the owner cancelled is dropped in silence", () => {
    const client = clientA();
    setSession("srv", client);
    const replies: string[] = [];
    const unsubscribe = subscribeAssistantReplies({ onReply: (text) => replies.push(text) });
    client.emit(timelineItem({ type: "assistant_message", text: "Partial answer that was" }, "t1"));
    client.emit(turnEnd("turn_canceled"));
    expect(replies).toEqual([]);
    // The buffer is gone: a later end of the same turn reads nothing.
    client.emit(turnEnd("turn_completed"));
    expect(replies).toEqual([]);
    unsubscribe();
  });

  it("the order of the owner cancels what is being read", () => {
    const client = clientA();
    setSession("srv", client);
    const onReply = vi.fn();
    const onUserMessage = vi.fn();
    const unsubscribe = subscribeAssistantReplies({ onReply, onUserMessage });
    client.emit(timelineItem({ type: "assistant_message", text: "Reading aloud." }, "t1"));
    client.emit(timelineItem({ type: "user_message", text: "Tais-toi" }));
    expect(onUserMessage).toHaveBeenCalledTimes(1);
    expect(onReply).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("a host without a client, then with one, hears what it says", () => {
    setSession("srv", null);
    const client = clientA();
    const partials: string[] = [];
    const unsubscribe = subscribeSlimeTranscripts({
      onPartial: (text) => partials.push(text),
    });
    client.emit(partial("d1", "silent"));
    expect(partials).toEqual([]);
    setSession("srv", client);
    client.emit(partial("d1", "heard"));
    expect(partials).toEqual(["heard"]);
    unsubscribe();
  });
});
