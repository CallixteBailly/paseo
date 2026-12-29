import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { resetSlimeAssistantAgent, slimeAssistantAgentStore } from "./agent-store";
import {
  FOLLOW_RETRY_MS,
  slimeAssistantFollowStore,
  startSlimeAssistantFollow,
} from "./slime-assistant-follow";

/** A host client whose timeline subscriptions and agent reads a test answers by hand. */
function fakeHostClient(name: string) {
  const subscriptions: Array<{
    agentId: string;
    handler: (message: never) => void;
    released: () => boolean;
  }> = [];
  const fetches: string[] = [];
  let fetchAnswer:
    | { status: string; pendingPermissions: Array<Record<string, unknown>> }
    | Error
    | null = null;
  const client = {
    name,
    subscribeAgentTimeline(agentId: string, handler: (message: never) => void) {
      let released = false;
      const handle = Object.assign(
        () => {
          released = true;
        },
        {
          ready: Promise.resolve(),
          subscriptionId: `sub-${name}-${subscriptions.length}`,
          release: async () => {
            released = true;
          },
        },
      );
      subscriptions.push({ agentId, handler, released: () => released });
      return handle;
    },
    async fetchAgent(agentId: string) {
      fetches.push(agentId);
      if (fetchAnswer instanceof Error) throw fetchAnswer;
      if (fetchAnswer === null) return null;
      return {
        agent: {
          id: agentId,
          status: fetchAnswer.status,
          pendingPermissions: fetchAnswer.pendingPermissions,
        },
        project: null,
      };
    },
    setFetchAnswer(
      answer: { status: string; pendingPermissions: Array<Record<string, unknown>> } | Error | null,
    ) {
      fetchAnswer = answer;
    },
    subscriptions,
    fetches,
    emit(message: unknown): void {
      const last = subscriptions.at(-1);
      if (last === undefined) throw new Error(`no follow on ${name} to emit on`);
      last.handler(message as never);
    },
  };
  return client;
}

type FakeHostClient = ReturnType<typeof fakeHostClient>;

function knowAgent(agentId: string, serverId: string): void {
  slimeAssistantAgentStore.setState({
    agent: {
      agentId,
      serverId,
      workspaceId: "ws-slime",
      providerId: "zai",
      model: "glm-5.4",
      approvals: "full",
      readiness: "ready",
    },
  });
}

function setSession(serverId: string, client: FakeHostClient | null): void {
  useSessionStore.setState({
    sessions: {
      [serverId]: {
        serverId,
        client,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
      },
    } as never,
  });
}

/** Waits until the read the subscription triggered has landed in the follow store. */
async function waitsForRead(predicate: () => boolean, what: string): Promise<void> {
  for (let spins = 0; spins < 200; spins += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`the follow never ${what}`);
}

let stopFollow: (() => void) | null = null;

beforeEach(() => {
  slimeAssistantFollowStore.setState({
    serverId: null,
    pendingPermissions: [],
    turnRunning: false,
  });
});

afterEach(() => {
  stopFollow?.();
  stopFollow = null;
  resetSlimeAssistantAgent();
  useSessionStore.setState({ sessions: {} });
  slimeAssistantFollowStore.setState({
    serverId: null,
    pendingPermissions: [],
    turnRunning: false,
  });
});

describe("the follow of the stream of the agent of the Slime", () => {
  it("the follow lands on the host the agent names, and a host A record is never read for host B", () => {
    const hostA = fakeHostClient("a");
    const hostB = fakeHostClient("b");
    setSession("srv-a", hostA);
    setSession2("srv-b", hostB);
    knowAgent("a-slime", "srv-a");
    stopFollow = startSlimeAssistantFollow();

    expect(hostA.subscriptions.map((s) => s.agentId)).toEqual(["a-slime"]);
    expect(hostB.subscriptions).toEqual([]);
    expect(slimeAssistantFollowStore.getState().serverId).toBe("srv-a");
  });

  it("a client replaced in the session store is followed again, and the first handle is released", () => {
    const first = fakeHostClient("first");
    setSession("srv", first);
    knowAgent("a-slime", "srv");
    stopFollow = startSlimeAssistantFollow();
    expect(first.subscriptions).toHaveLength(1);

    // The reconnection of the host replaces the client: the follow lets the old handle go and
    // asks the new client for the same timeline.
    const second = fakeHostClient("second");
    setSession("srv", second);
    expect(first.subscriptions[0]?.released()).toBe(true);
    expect(second.subscriptions.map((s) => s.agentId)).toEqual(["a-slime"]);
  });

  it("the host of the store removed, the follow lets go and forgets what it held", () => {
    const host = fakeHostClient("only");
    setSession("srv", host);
    knowAgent("a-slime", "srv");
    stopFollow = startSlimeAssistantFollow();
    expect(host.subscriptions).toHaveLength(1);

    useSessionStore.setState({ sessions: {} });
    expect(host.subscriptions[0]?.released()).toBe(true);
    expect(slimeAssistantFollowStore.getState().serverId).toBeNull();
    expect(slimeAssistantFollowStore.getState().pendingPermissions).toEqual([]);
  });

  it("the subscription gone live, the agent is read: what waited shows, and a turn still running thinks", async () => {
    const host = fakeHostClient("only");
    host.setFetchAnswer({
      status: "running",
      pendingPermissions: [
        { id: "req-1", provider: "test", name: "shell", kind: "tool", title: "Run the build" },
      ],
    });
    setSession("srv", host);
    knowAgent("a-slime", "srv");
    stopFollow = startSlimeAssistantFollow();

    // The subscribe replays nothing: the read that follows it is what carries the facts.
    await waitsForRead(
      () =>
        slimeAssistantFollowStore.getState().turnRunning &&
        slimeAssistantFollowStore.getState().pendingPermissions.length === 1,
      "read the agent at the live subscription",
    );
    expect(host.fetches).toEqual(["a-slime"]);
  });

  it("the subscription restored after a reconnection, the agent is read again: a turn that ended in the dark stops thinking", async () => {
    const host = fakeHostClient("only");
    host.setFetchAnswer({ status: "running", pendingPermissions: [] });
    setSession("srv", host);
    knowAgent("a-slime", "srv");
    stopFollow = startSlimeAssistantFollow();
    await waitsForRead(() => slimeAssistantFollowStore.getState().turnRunning, "read a live agent");

    // The client was away: the turn ended there, and the restored subscription reads so.
    host.setFetchAnswer({ status: "idle", pendingPermissions: [] });
    host.emit({
      type: "agent.timeline.subscription_restored",
      payload: { agentId: "a-slime", subscriptionId: "sub" },
    });
    await waitsForRead(
      () => !slimeAssistantFollowStore.getState().turnRunning,
      "read a restored agent",
    );
    expect(host.fetches).toEqual(["a-slime", "a-slime"]);
  });

  it("a follow whose subscription errors lets go and asks again after its delay, never at once", async () => {
    vi.useFakeTimers();
    try {
      const host = fakeHostClient("only");
      setSession("srv", host);
      knowAgent("a-slime", "srv");
      stopFollow = startSlimeAssistantFollow();
      expect(host.subscriptions).toHaveLength(1);

      host.emit({
        type: "agent.timeline.error",
        payload: { agentId: "a-slime", error: "the delivery failed" },
      });
      // Not at once: an agent that refuses its timeline on every ask must not turn the follow
      // into a storm of subscriptions.
      expect(host.subscriptions).toHaveLength(1);
      // The stores speak meanwhile: the same key still waits for its retry.
      setSession("srv", host);
      expect(host.subscriptions).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(FOLLOW_RETRY_MS);
      expect(host.subscriptions).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("another agent is asked at once after an error, without waiting for the retry", () => {
    const host = fakeHostClient("only");
    setSession("srv", host);
    knowAgent("a-slime", "srv");
    stopFollow = startSlimeAssistantFollow();
    host.emit({
      type: "agent.timeline.error",
      payload: { agentId: "a-slime", error: "the delivery failed" },
    });
    expect(host.subscriptions).toHaveLength(1);
    // The Slime was given another agent: its stream is asked now.
    knowAgent("a-slime-2", "srv");
    expect(host.subscriptions).toHaveLength(2);
    expect(host.subscriptions.at(-1)?.agentId).toBe("a-slime-2");
  });

  it("the events of the stream keep the facts while the subscription lives", () => {
    const host = fakeHostClient("only");
    setSession("srv", host);
    knowAgent("a-slime", "srv");
    stopFollow = startSlimeAssistantFollow();

    const request = { id: "req-1", provider: "test", name: "shell", kind: "tool" };
    host.emit({
      type: "agent_stream",
      payload: {
        agentId: "a-slime",
        timestamp: "2026-12-29T12:00:00.000Z",
        event: { type: "turn_started", provider: "test" },
      },
    });
    host.emit({
      type: "agent_stream",
      payload: {
        agentId: "a-slime",
        timestamp: "2026-12-29T12:00:01.000Z",
        event: { type: "permission_requested", provider: "test", request },
      },
    });
    expect(slimeAssistantFollowStore.getState().turnRunning).toBe(true);
    expect(slimeAssistantFollowStore.getState().pendingPermissions.map((p) => p.requestId)).toEqual(
      ["req-1"],
    );

    host.emit({
      type: "agent_stream",
      payload: {
        agentId: "a-slime",
        timestamp: "2026-12-29T12:00:02.000Z",
        event: { type: "turn_completed", provider: "test" },
      },
    });
    expect(slimeAssistantFollowStore.getState().turnRunning).toBe(false);
    // The permission still waits: only its own resolution takes it off.
    expect(slimeAssistantFollowStore.getState().pendingPermissions).toHaveLength(1);

    host.emit({
      type: "agent_stream",
      payload: {
        agentId: "a-slime",
        timestamp: "2026-12-29T12:00:03.000Z",
        event: {
          type: "permission_resolved",
          provider: "test",
          requestId: "req-1",
          resolution: { behavior: "allow" },
        },
      },
    });
    expect(slimeAssistantFollowStore.getState().pendingPermissions).toEqual([]);
  });
});

/** Seeds a second host beside the first: the sessions object takes both. */
function setSession2(serverId: string, client: FakeHostClient): void {
  const sessions = useSessionStore.getState().sessions;
  useSessionStore.setState({
    sessions: {
      ...sessions,
      [serverId]: {
        serverId,
        client,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
      },
    } as never,
  });
}
