import { afterEach, describe, expect, it } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { resetSlimeAssistantAgent, slimeAssistantAgentStore } from "./agent-store";
import {
  askSlimeAssistant,
  buildSlimeOrder,
  ensureSlimeAssistant,
  slimeReadinessSentence,
  type SlimeBrainClient,
  type SlimeBrainEnsureAnswer,
} from "./assistant-client";

/** A brain client whose asks and sends a test reads back. */
function fakeBrain(answer: SlimeBrainEnsureAnswer | Error): {
  client: SlimeBrainClient;
  asks: Array<{ providerId?: string; model?: string; approvals?: string }>;
  sends: Array<{ agentId: string; text: string }>;
  state: { refuseSends: boolean };
} {
  const asks: Array<{ providerId?: string; model?: string; approvals?: string }> = [];
  const sends: Array<{ agentId: string; text: string }> = [];
  const state = { refuseSends: false };
  const client: SlimeBrainClient = {
    async slimeAgentEnsure(input) {
      asks.push(input);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    async sendAgentMessage(agentId, text) {
      if (state.refuseSends) throw new Error("the host refused the send");
      sends.push({ agentId, text });
      return {};
    },
  };
  return { client, asks, sends, state };
}

function answerOf(patch: Partial<SlimeBrainEnsureAnswer> = {}): SlimeBrainEnsureAnswer {
  return {
    agentId: "a-slime",
    workspaceId: "ws-slime",
    created: false,
    providerId: "zai",
    model: "glm-5.4",
    approvals: "full",
    readiness: "ready",
    error: null,
    ...patch,
  };
}

afterEach(() => {
  resetSlimeAssistantAgent();
  useSessionStore.setState({ sessions: {} });
});

describe("the order the Slime reads", () => {
  it("without a project the order goes alone", () => {
    expect(buildSlimeOrder({ text: "check the nightly run", project: null })).toBe(
      "check the nightly run",
    );
  });

  it("with a project a first line names it, then an empty line, then the order", () => {
    expect(
      buildSlimeOrder({ text: "check the nightly run", project: { displayName: "demo" } }),
    ).toBe("[Project: demo]\n\ncheck the nightly run");
  });

  it("a text that opens with its own line of project is not doubled", () => {
    const text = "[Project: demo]\n\ncheck the nightly run";
    expect(buildSlimeOrder({ text, project: { displayName: "other" } })).toBe(text);
  });
});

describe("the ask that gives the Slime its agent", () => {
  it("the picked provider and model go out, the empty ones stay home", async () => {
    const brain = fakeBrain(answerOf());
    const outcome = await ensureSlimeAssistant({
      serverId: "srv",
      client: brain.client,
      settings: { providerId: "zai", model: "glm-5.4", approvals: "ask" },
    });
    expect(brain.asks).toEqual([{ providerId: "zai", model: "glm-5.4", approvals: "ask" }]);
    expect(outcome).toEqual(answerOf());
    // The store the windows share now knows the agent, with what the daemon settled and the
    // host that answered.
    expect(slimeAssistantAgentStore.getState().agent).toEqual({
      agentId: "a-slime",
      serverId: "srv",
      workspaceId: "ws-slime",
      providerId: "zai",
      model: "glm-5.4",
      approvals: "full",
      readiness: "ready",
    });
  });

  it("an empty provider and model go out as nothing, so the daemon keeps what it has", async () => {
    const brain = fakeBrain(answerOf());
    await ensureSlimeAssistant({
      serverId: "srv",
      client: brain.client,
      settings: { providerId: "", model: "", approvals: "full" },
    });
    expect(brain.asks).toEqual([{ approvals: "full" }]);
  });

  it("approvals left out go out as nothing: a plain re-ask keeps what the daemon settled", async () => {
    const brain = fakeBrain(answerOf());
    await ensureSlimeAssistant({
      serverId: "srv",
      client: brain.client,
      settings: { providerId: "", model: "" },
    });
    expect(brain.asks).toEqual([{}]);
  });

  it("a readiness of a model that does not answer still writes the agent it got", async () => {
    const brain = fakeBrain(
      answerOf({ agentId: "a-slime", workspaceId: null, readiness: "key-missing" }),
    );
    const outcome = await ensureSlimeAssistant({
      serverId: "srv",
      client: brain.client,
      settings: { providerId: "", model: "", approvals: "full" },
    });
    expect(outcome.readiness).toBe("key-missing");
    expect(slimeAssistantAgentStore.getState().agent?.readiness).toBe("key-missing");
  });

  it("a refusal of the daemon answers instead of throwing, and writes the store not", async () => {
    const brain = fakeBrain(new Error("the host refused"));
    const outcome = await ensureSlimeAssistant({
      serverId: "srv",
      client: brain.client,
      settings: { providerId: "zai", model: "", approvals: "full" },
    });
    expect(outcome.agentId).toBeNull();
    expect(outcome.readiness).toBe("provider-missing");
    expect(outcome.error).toBe("the host refused");
    expect(slimeAssistantAgentStore.getState().agent).toBeNull();
  });
});

describe("the send of an order to the agent of the Slime", () => {
  it("the order goes through the chat method of the host's client, built for its project", async () => {
    const brain = fakeBrain(answerOf());
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client: brain.client,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
        },
      } as never,
    });
    const sent = await askSlimeAssistant({
      serverId: "srv",
      agentId: "a-slime",
      text: "check the nightly run",
      project: { displayName: "demo" },
    });
    expect(sent).toBe(true);
    expect(brain.sends).toEqual([
      { agentId: "a-slime", text: "[Project: demo]\n\ncheck the nightly run" },
    ]);
  });

  it("a host without a client sends nothing, and answers false", async () => {
    const brain = fakeBrain(answerOf());
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client: null,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
        },
      } as never,
    });
    const sent = await askSlimeAssistant({
      serverId: "srv",
      agentId: "a-slime",
      text: "check",
      project: null,
    });
    expect(sent).toBe(false);
    expect(brain.sends).toEqual([]);
  });

  it("a send the host refuses answers false, so the caller gives the order back", async () => {
    const brain = fakeBrain(answerOf());
    brain.state.refuseSends = true;
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client: brain.client,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
        },
      } as never,
    });
    const sent = await askSlimeAssistant({
      serverId: "srv",
      agentId: "a-slime",
      text: "check",
      project: null,
    });
    expect(sent).toBe(false);
    expect(brain.sends).toEqual([]);
  });
});

describe("the sentence of each readiness", () => {
  it("each readiness answers with its own key", () => {
    expect(slimeReadinessSentence("ready")).toBe("slime.assistant.readiness.ready");
    expect(slimeReadinessSentence("provider-missing")).toBe(
      "slime.assistant.readiness.providerMissing",
    );
    expect(slimeReadinessSentence("provider-disabled")).toBe(
      "slime.assistant.readiness.providerDisabled",
    );
    expect(slimeReadinessSentence("provider-unavailable")).toBe(
      "slime.assistant.readiness.providerUnavailable",
    );
    expect(slimeReadinessSentence("key-missing")).toBe("slime.assistant.readiness.keyMissing");
    expect(slimeReadinessSentence("model-missing")).toBe("slime.assistant.readiness.modelMissing");
  });
});
