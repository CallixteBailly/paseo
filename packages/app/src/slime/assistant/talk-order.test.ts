import { afterEach, describe, expect, it } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { useDraftStore } from "@/stores/draft-store";
import { NEW_WORKSPACE_DRAFT_KEY } from "@/stores/draft-keys";
import { resetSlimeAssistantAgent, slimeAssistantAgentStore } from "./agent-store";
import { sendTalkOrder } from "./talk-order";

/** A host client whose sends a test reads back. */
function fakeHostClient() {
  const sends: Array<{ agentId: string; text: string }> = [];
  return {
    sends,
    subscribeRawMessages: () => () => {},
    sendAgentMessage: async (agentId: string, text: string) => {
      sends.push({ agentId, text });
      return {};
    },
  };
}

function knowAgent(patch: {
  agentId?: string;
  serverId?: string;
  readiness?: "ready" | "key-missing";
}): void {
  slimeAssistantAgentStore.setState({
    agent: {
      agentId: patch.agentId ?? "a-slime",
      serverId: patch.serverId ?? "srv",
      workspaceId: "ws-slime",
      providerId: "zai",
      model: "glm-5.4",
      approvals: "full",
      readiness: patch.readiness ?? "ready",
    },
  });
}

afterEach(() => {
  resetSlimeAssistantAgent();
  useSessionStore.setState({ sessions: {} });
  useDraftStore.setState({ drafts: {} });
});

describe("where a talked order goes", () => {
  it("an order heard on the host of the agent of the Slime goes to that agent, and stages no draft", async () => {
    const client = fakeHostClient();
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
        },
      } as never,
    });
    knowAgent({ serverId: "srv" });

    sendTalkOrder({ serverId: "srv", text: "check the nightly run" });
    await expect
      .poll(() => client.sends)
      .toEqual([{ agentId: "a-slime", text: "check the nightly run" }]);
    expect(useDraftStore.getState().drafts).toEqual({});
  });

  it("an order heard on another host than the agent of the Slime stages as today", () => {
    const client = fakeHostClient();
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
        },
      } as never,
    });
    // The window knows the agent of another host: it cannot take an order heard here.
    knowAgent({ serverId: "other" });

    sendTalkOrder({ serverId: "srv", text: "check the nightly run" });
    expect(client.sends).toEqual([]);
    // The staging publishes after paint: the flush is what a mounted composer would read.
    useDraftStore.getState().flushDraftText(NEW_WORKSPACE_DRAFT_KEY);
    expect(useDraftStore.getState().drafts[NEW_WORKSPACE_DRAFT_KEY]?.input.text).toBe(
      "check the nightly run",
    );
  });

  it("an order heard while no agent is known, or while no model answers, stages as today", () => {
    const client = fakeHostClient();
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
        },
      } as never,
    });

    sendTalkOrder({ serverId: "srv", text: "check the nightly run" });
    expect(client.sends).toEqual([]);
    useDraftStore.getState().flushDraftText(NEW_WORKSPACE_DRAFT_KEY);
    expect(useDraftStore.getState().drafts[NEW_WORKSPACE_DRAFT_KEY]?.input.text).toBe(
      "check the nightly run",
    );

    // The store learned an agent, but its provider has no key: the New workspace flow takes it.
    knowAgent({ serverId: "srv", readiness: "key-missing" });
    useDraftStore.setState({ drafts: {} });
    sendTalkOrder({ serverId: "srv", text: "check again" });
    expect(client.sends).toEqual([]);
    useDraftStore.getState().flushDraftText(NEW_WORKSPACE_DRAFT_KEY);
    expect(useDraftStore.getState().drafts[NEW_WORKSPACE_DRAFT_KEY]?.input.text).toBe(
      "check again",
    );
  });
});
