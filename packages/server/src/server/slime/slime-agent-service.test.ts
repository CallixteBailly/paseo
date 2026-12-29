import { describe, expect, test } from "vitest";
import { access } from "node:fs/promises";
import path from "node:path";
import type { AgentModelDefinition, JsonValue } from "@getpaseo/protocol/agent-types";
import type { ProviderConfigField } from "@getpaseo/protocol/provider-config";
import { SLIME_ASSISTANT_LABEL } from "@getpaseo/protocol/slime/agent";

import { PASEO_MCP_SERVER_NAME } from "../agent/runtime-mcp-config.js";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { SLIME_AGENT_PROMPT, SLIME_AGENT_PROMPT_VERSION } from "./slime-agent-prompt.js";
import {
  SLIME_AGENT_TITLE,
  createSlimeAgentService,
  type SlimeAgentAgentInput,
  type SlimeAgentProviderEntry,
  type SlimeAgentRecordView,
  type SlimeAgentServiceDeps,
  type SlimeAgentWorkspaceInput,
} from "./slime-agent-service.js";

interface Harness {
  deps: SlimeAgentServiceDeps;
  paseoHome: string;
  providers: Map<string, SlimeAgentProviderEntry>;
  agents: SlimeAgentRecordView[];
  running: Set<string>;
  createdWorkspaces: SlimeAgentWorkspaceInput[];
  createdAgents: SlimeAgentAgentInput[];
  updatedModels: Array<{ agentId: string; model: string }>;
  archived: string[];
}

function recordOf(overrides: Partial<SlimeAgentRecordView> = {}): SlimeAgentRecordView {
  return {
    id: "agent_1",
    labels: { [SLIME_ASSISTANT_LABEL]: "true" },
    metadata: { slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION } },
    lastStatus: "idle",
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    provider: "zai",
    model: "glm-5.4",
    workspaceId: "ws_1",
    ...overrides,
  };
}

function providerEntry(overrides: Partial<SlimeAgentProviderEntry> = {}): SlimeAgentProviderEntry {
  return {
    id: "zai",
    enabled: true,
    status: "ready",
    error: null,
    models: null,
    instanceSettings: null,
    ...overrides,
  };
}

function modelOf(overrides: Partial<AgentModelDefinition> = {}): AgentModelDefinition {
  return { id: "glm-5.4", label: "GLM 5.4", ...overrides };
}

function secretField(overrides: Partial<ProviderConfigField> = {}): ProviderConfigField {
  return {
    type: "secret",
    key: "apiKey",
    label: "API key",
    required: true,
    ...overrides,
  } as ProviderConfigField;
}

async function harness(): Promise<Harness> {
  const paseoHome = await createTempDir("slime-agent-service-");
  const providers = new Map<string, SlimeAgentProviderEntry>();
  const agents: SlimeAgentRecordView[] = [];
  const running = new Set<string>();
  const createdWorkspaces: SlimeAgentWorkspaceInput[] = [];
  const createdAgents: SlimeAgentAgentInput[] = [];
  const updatedModels: Array<{ agentId: string; model: string }> = [];
  const archived: string[] = [];
  let nextWorkspace = 0;
  let nextAgent = 0;
  const deps: SlimeAgentServiceDeps = {
    providers: async (providerId) => providers.get(providerId) ?? null,
    listAgents: async () => [...agents],
    isRunning: async (agentId) => running.has(agentId),
    isWorkspaceActive: async () => true,
    createWorkspace: async (input) => {
      createdWorkspaces.push(input);
      return `ws_${(nextWorkspace += 1)}`;
    },
    createAgent: async (input) => {
      createdAgents.push(input);
      const id = `agent_${(nextAgent += 1)}`;
      // The store of the daemon learns the agent as a live record, as the real one would.
      agents.push(
        recordOf({
          id,
          workspaceId: input.workspaceId,
          provider: input.config.provider,
          model: input.config.model,
          metadata: input.metadata,
          createdAt: `2026-01-0${nextAgent}T00:00:00.000Z`,
        }),
      );
      return id;
    },
    updateAgentModel: async (agentId, model) => {
      updatedModels.push({ agentId, model });
      const record = agents.find((agent) => agent.id === agentId);
      if (record) {
        agents[agents.indexOf(record)] = { ...record, model };
      }
      return null;
    },
    archiveAgent: async (agentId) => {
      archived.push(agentId);
      const record = agents.find((agent) => agent.id === agentId);
      if (record) {
        agents[agents.indexOf(record)] = { ...record, archivedAt: "2026-01-02T00:00:00.000Z" };
      }
    },
    paseoHome,
    toolNames: ["list_agents", "create_agent", "schedule_logs"],
  };
  return {
    deps,
    paseoHome,
    providers,
    agents,
    running,
    createdWorkspaces,
    createdAgents,
    updatedModels,
    archived,
  };
}

describe("the service of the brain of the Slime", () => {
  test("a provider the daemon does not know gives provider-missing and creates nothing", async () => {
    const h = await harness();
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    expect(outcome).toEqual({
      agentId: null,
      workspaceId: null,
      created: false,
      providerId: null,
      model: null,
      approvals: "full",
      readiness: "provider-missing",
      error: null,
    });
    expect(h.createdWorkspaces).toHaveLength(0);
    expect(h.createdAgents).toHaveLength(0);
  });

  test("a disabled provider gives provider-disabled before the key is even read", async () => {
    const h = await harness();
    h.providers.set(
      "zai",
      providerEntry({
        enabled: false,
        instanceSettings: { fields: [], values: {}, secretStatus: {} },
      }),
    );
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    expect(outcome.readiness).toBe("provider-disabled");
    expect(h.createdAgents).toHaveLength(0);
  });

  test("a provider that cannot start gives provider-unavailable with its own sentence", async () => {
    const missingProgram = await harness();
    missingProgram.providers.set(
      "zai",
      providerEntry({ status: "unavailable", error: "the program of the provider is missing" }),
    );
    const refused = await createSlimeAgentService(missingProgram.deps).ensure({});
    expect(refused.readiness).toBe("provider-unavailable");
    expect(refused.error).toBe("the program of the provider is missing");
    expect(refused.agentId).toBeNull();
    expect(missingProgram.createdAgents).toHaveLength(0);

    const failedProbe = await harness();
    failedProbe.providers.set(
      "zai",
      providerEntry({ status: "error", error: "the probe of the provider failed" }),
    );
    const failed = await createSlimeAgentService(failedProbe.deps).ensure({});
    expect(failed.readiness).toBe("provider-unavailable");
    expect(failed.error).toBe("the probe of the provider failed");

    const loading = await harness();
    loading.providers.set("zai", providerEntry({ status: "loading", error: null }));
    const unsettled = await createSlimeAgentService(loading.deps).ensure({});
    expect(unsettled.readiness).toBe("provider-unavailable");
    expect(unsettled.error).toContain("cannot start");
  });

  test("an agent that exists is answered with the readiness of its provider, untouched", async () => {
    const h = await harness();
    h.providers.set(
      "zai",
      providerEntry({ status: "unavailable", error: "the program of the provider is missing" }),
    );
    h.agents.push(recordOf({ id: "agent_1" }));
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    expect(outcome).toMatchObject({
      agentId: "agent_1",
      workspaceId: "ws_1",
      created: false,
      providerId: "zai",
      model: "glm-5.4",
      readiness: "provider-unavailable",
    });
    // The refusal of the settled request speaks: the cause, and what the agent stays on.
    expect(outcome.error).toContain("the program of the provider is missing");
    expect(outcome.error).toContain("stays on zai / glm-5.4");
    expect(h.archived).toHaveLength(0);
    expect(h.updatedModels).toHaveLength(0);
    expect(h.createdAgents).toHaveLength(0);
  });

  test("a provider whose authentication field is empty gives key-missing", async () => {
    const h = await harness();
    h.providers.set(
      "zai",
      providerEntry({
        instanceSettings: {
          fields: [secretField()],
          values: { credentialSource: "api_key" } as Record<string, JsonValue>,
          secretStatus: {},
        },
      }),
    );
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    expect(outcome.readiness).toBe("key-missing");
    expect(h.createdAgents).toHaveLength(0);
  });

  test("a provider whose key is set, or that needs no key, answers ready", async () => {
    const h = await harness();
    h.providers.set(
      "zai",
      providerEntry({
        instanceSettings: {
          fields: [secretField()],
          values: { credentialSource: "api_key" } as Record<string, JsonValue>,
          secretStatus: { apiKey: true },
        },
      }),
    );
    expect((await createSlimeAgentService(h.deps).ensure({})).readiness).toBe("ready");

    const noFields = await harness();
    noFields.providers.set("zai", providerEntry({ instanceSettings: null }));
    expect((await createSlimeAgentService(noFields.deps).ensure({})).readiness).toBe("ready");

    const hidden = await harness();
    hidden.providers.set(
      "zai",
      providerEntry({
        instanceSettings: {
          fields: [secretField({ visibleWhen: { key: "credentialSource", equals: "cli_login" } })],
          values: { credentialSource: "api_key" } as Record<string, JsonValue>,
          secretStatus: {},
        },
      }),
    );
    // The field is hidden under these settings: its empty secret is not the key of the daemon.
    expect((await createSlimeAgentService(hidden.deps).ensure({})).readiness).toBe("ready");
  });

  test("a model the provider does not serve gives model-missing, by id, alias or selectability", async () => {
    const closed = await harness();
    closed.providers.set("zai", providerEntry({ models: [modelOf({ id: "other" })] }));
    const refused = await createSlimeAgentService(closed.deps).ensure({});
    expect(refused.readiness).toBe("model-missing");
    expect(refused.agentId).toBeNull();

    const unselectable = await harness();
    unselectable.providers.set(
      "zai",
      providerEntry({
        models: [modelOf({ id: "hidden", isSelectable: false }), modelOf()],
      }),
    );
    const hidden = await createSlimeAgentService(unselectable.deps).ensure({ model: "hidden" });
    expect(hidden.readiness).toBe("model-missing");

    const serving = await harness();
    serving.providers.set("zai", providerEntry({ models: [modelOf()] }));
    const given = await createSlimeAgentService(serving.deps).ensure({});
    expect(given.readiness).toBe("ready");
    expect(given.model).toBe("glm-5.4");
    expect(given.created).toBe(true);

    const byAlias = await harness();
    byAlias.providers.set("zai", providerEntry({ models: [modelOf({ aliases: ["glm"] })] }));
    // The alias is settled on the id the provider serves it under, so a later request that
    // names the alias again finds the same model and moves nothing.
    const alias = await createSlimeAgentService(byAlias.deps).ensure({ model: "glm" });
    expect(alias.readiness).toBe("ready");
    expect(alias.created).toBe(true);
    expect(alias.model).toBe("glm-5.4");
    expect(byAlias.createdAgents[0]!.config.model).toBe("glm-5.4");
  });

  test("a creation carries the exact workspace, config, labels, metadata and policy", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    const dir = path.join(h.paseoHome, "slime");
    expect(outcome).toMatchObject({
      agentId: "agent_1",
      workspaceId: "ws_1",
      created: true,
      providerId: "zai",
      model: "glm-5.4",
      approvals: "full",
      readiness: "ready",
      error: null,
    });
    expect(h.createdWorkspaces).toEqual([
      { path: dir, title: SLIME_AGENT_TITLE, background: true },
    ]);
    expect(h.createdAgents).toHaveLength(1);
    const created = h.createdAgents[0]!;
    expect(created.workspaceId).toBe(outcome.workspaceId);
    expect(created.cwd).toBe(dir);
    expect(created.background).toBe(true);
    expect(created.title).toBe(SLIME_AGENT_TITLE);
    expect(created.labels).toEqual({ [SLIME_ASSISTANT_LABEL]: "true" });
    expect(created.metadata).toEqual({
      slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION },
    });
    expect(created.config.provider).toBe("zai");
    expect(created.config.cwd).toBe(dir);
    expect(created.config.model).toBe("glm-5.4");
    expect(created.config.systemPrompt).toBe(SLIME_AGENT_PROMPT);
    expect(created.config.toolPolicy).toEqual({
      preapproved: [
        { kind: "mcp", server: PASEO_MCP_SERVER_NAME, tool: "list_agents" },
        { kind: "mcp", server: PASEO_MCP_SERVER_NAME, tool: "create_agent" },
        { kind: "mcp", server: PASEO_MCP_SERVER_NAME, tool: "schedule_logs" },
      ],
      unmatched: "ask",
    });
  });

  test("the second call finds the agent and creates nothing again", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    const service = createSlimeAgentService(h.deps);
    const first = await service.ensure({});
    expect(first.created).toBe(true);
    const second = await service.ensure({});
    expect(second).toEqual({
      ...first,
      created: false,
    });
    expect(h.createdWorkspaces).toHaveLength(1);
    expect(h.createdAgents).toHaveLength(1);
    expect(h.archived).toHaveLength(0);
  });

  test("a field left out keeps what the agent has, and nothing changed replaces nothing", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(
      recordOf({
        id: "agent_1",
        provider: "zai",
        model: "older",
        metadata: { slime: { approvals: "ask", promptVersion: SLIME_AGENT_PROMPT_VERSION } },
      }),
    );
    const service = createSlimeAgentService(h.deps);
    const leftOut = await service.ensure({});
    expect(leftOut).toMatchObject({
      agentId: "agent_1",
      providerId: "zai",
      model: "older",
      approvals: "ask",
      readiness: "ready",
      created: false,
    });
    expect(h.archived).toHaveLength(0);
    expect(h.updatedModels).toHaveLength(0);

    const same = await service.ensure({ providerId: "zai", model: "older", approvals: "ask" });
    expect(same).toMatchObject({ agentId: "agent_1", approvals: "ask", created: false });
    expect(h.archived).toHaveLength(0);
    expect(h.updatedModels).toHaveLength(0);
    expect(h.createdAgents).toHaveLength(0);
  });

  test("two requests that arrive together give one workspace and one agent", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    // The store of the daemon takes its time: without the lock, both calls would find nothing.
    const inner = h.deps.listAgents;
    h.deps.listAgents = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return inner();
    };
    const service = createSlimeAgentService(h.deps);
    const [first, second] = await Promise.all([service.ensure({}), service.ensure({})]);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.agentId).toBe(first.agentId);
    expect(h.createdWorkspaces).toHaveLength(1);
    expect(h.createdAgents).toHaveLength(1);
  });

  test("any unarchived labelled record is the agent, and the others are archived", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(
      recordOf({ id: "agent_old", createdAt: "2026-01-01T00:00:00.000Z" }),
      recordOf({
        id: "agent_interrupted",
        createdAt: "2026-02-01T00:00:00.000Z",
        lastStatus: "closed",
      }),
      recordOf({ id: "agent_tie_a", createdAt: "2026-03-01T00:00:00.000Z" }),
      recordOf({ id: "agent_tie_b", createdAt: "2026-03-01T00:00:00.000Z" }),
    );
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    // The latest by creation time, then by id: a record a restart closed is still the agent.
    expect(outcome.agentId).toBe("agent_tie_b");
    expect(outcome.created).toBe(false);
    expect(h.archived).toEqual(["agent_old", "agent_interrupted", "agent_tie_a"]);

    const runningOrphan = await harness();
    runningOrphan.providers.set("zai", providerEntry());
    runningOrphan.agents.push(
      recordOf({ id: "agent_orphan", createdAt: "2026-01-01T00:00:00.000Z" }),
      recordOf({ id: "agent_new", createdAt: "2026-02-01T00:00:00.000Z" }),
    );
    runningOrphan.running.add("agent_orphan");
    await createSlimeAgentService(runningOrphan.deps).ensure({});
    // An orphan with a turn under way waits for the next request; it is never killed.
    expect(runningOrphan.archived).toEqual([]);
    expect(runningOrphan.updatedModels).toHaveLength(0);
  });

  test("other approvals or an older prompt replace the agent, and its workspace stays", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(
      recordOf({
        id: "agent_1",
        metadata: { slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION } },
      }),
    );
    const changed = await createSlimeAgentService(h.deps).ensure({ approvals: "ask" });
    expect(changed.created).toBe(true);
    expect(changed.approvals).toBe("ask");
    expect(h.archived).toEqual(["agent_1"]);
    // The folder and its memory stay: the new agent takes the workspace of the old one.
    expect(h.createdWorkspaces).toHaveLength(0);
    expect(h.createdAgents[0]!.workspaceId).toBe("ws_1");
    expect(h.createdAgents[0]!.metadata).toEqual({
      slime: { approvals: "ask", promptVersion: SLIME_AGENT_PROMPT_VERSION },
    });
    // The ask policy preapproves the reads of the fake catalog only.
    expect(h.createdAgents[0]!.config.toolPolicy.preapproved).toEqual([
      { kind: "mcp", server: PASEO_MCP_SERVER_NAME, tool: "list_agents" },
      { kind: "mcp", server: PASEO_MCP_SERVER_NAME, tool: "schedule_logs" },
    ]);

    const older = await harness();
    older.providers.set("zai", providerEntry());
    older.agents.push(
      recordOf({
        id: "agent_old",
        metadata: {
          slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION - 1 },
        },
      }),
    );
    await createSlimeAgentService(older.deps).ensure({});
    expect(older.archived).toEqual(["agent_old"]);
    expect(older.createdAgents).toHaveLength(1);

    const unlabeled = await harness();
    unlabeled.providers.set("zai", providerEntry());
    unlabeled.agents.push(recordOf({ id: "agent_plain", metadata: {} }));
    await createSlimeAgentService(unlabeled.deps).ensure({});
    expect(unlabeled.archived).toEqual(["agent_plain"]);
    expect(unlabeled.createdAgents).toHaveLength(1);
  });

  test("a replace whose workspace is gone builds the new one before the old agent goes", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", workspaceId: "ws_gone" }));
    h.deps.isWorkspaceActive = async (workspaceId) => workspaceId !== "ws_gone";
    const order: string[] = [];
    h.deps.createWorkspace = async (input) => {
      order.push("workspace");
      h.createdWorkspaces.push(input);
      return "ws_new";
    };
    h.deps.archiveAgent = async (agentId) => {
      order.push("archive");
      h.archived.push(agentId);
    };
    const outcome = await createSlimeAgentService(h.deps).ensure({ approvals: "ask" });
    expect(order).toEqual(["workspace", "archive"]);
    expect(outcome.created).toBe(true);
    expect(outcome.workspaceId).toBe("ws_new");
    expect(h.createdAgents[0]!.workspaceId).toBe("ws_new");
  });

  test("a workspace that cannot be created leaves the old agent in place", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(
      recordOf({
        id: "agent_1",
        metadata: {
          slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION - 1 },
        },
      }),
    );
    h.deps.isWorkspaceActive = async () => false;
    h.deps.createWorkspace = async () => {
      throw new Error("the folder could not be created");
    };
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    expect(outcome.agentId).toBeNull();
    expect(outcome.error).toBe("the folder could not be created");
    expect(h.archived).toHaveLength(0);
    expect(h.createdAgents).toHaveLength(0);
  });

  test("a different model on an agent with no turn under way is updated in place", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", model: "other" }));
    const outcome = await createSlimeAgentService(h.deps).ensure({ model: "glm-5.4" });
    expect(outcome).toMatchObject({
      agentId: "agent_1",
      created: false,
      providerId: "zai",
      model: "glm-5.4",
      readiness: "ready",
    });
    expect(h.updatedModels).toEqual([{ agentId: "agent_1", model: "glm-5.4" }]);
    expect(h.archived).toHaveLength(0);
    expect(h.createdAgents).toHaveLength(0);
  });

  test("a warning notice of the model update travels in the answer", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", model: "other" }));
    h.deps.updateAgentModel = async () => "The model applies next turn";
    const outcome = await createSlimeAgentService(h.deps).ensure({ model: "glm-5.4" });
    expect(outcome.model).toBe("glm-5.4");
    expect(outcome.error).toBe("The model applies next turn");
    expect(outcome.agentId).toBe("agent_1");
  });

  test("an agent with a turn under way is left alone and answered as it runs", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", model: "other" }));
    h.running.add("agent_1");
    const outcome = await createSlimeAgentService(h.deps).ensure({ model: "glm-5.4" });
    expect(outcome).toMatchObject({
      agentId: "agent_1",
      providerId: "zai",
      model: "other",
      readiness: "ready",
      created: false,
    });
    expect(h.updatedModels).toHaveLength(0);
    expect(h.archived).toHaveLength(0);

    const staleApprovals = await harness();
    staleApprovals.providers.set("zai", providerEntry());
    staleApprovals.agents.push(
      recordOf({
        id: "agent_1",
        metadata: { slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION - 1 } },
      }),
    );
    staleApprovals.running.add("agent_1");
    const left = await createSlimeAgentService(staleApprovals.deps).ensure({});
    expect(left.agentId).toBe("agent_1");
    expect(staleApprovals.archived).toHaveLength(0);
    expect(staleApprovals.createdAgents).toHaveLength(0);
  });

  test("a left alone agent is answered with the readiness of what it runs with", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.providers.set(
      "claude",
      providerEntry({ id: "claude", status: "error", error: "the probe of claude failed" }),
    );
    h.agents.push(recordOf({ id: "agent_1", provider: "claude", model: "sonnet" }));
    h.running.add("agent_1");
    const outcome = await createSlimeAgentService(h.deps).ensure({ providerId: "zai" });
    expect(outcome).toMatchObject({
      agentId: "agent_1",
      providerId: "claude",
      model: "sonnet",
      readiness: "provider-unavailable",
      created: false,
    });
    expect(outcome.error).toBe("the probe of claude failed");

    const disabled = await harness();
    disabled.providers.set("zai", providerEntry());
    disabled.providers.set("claude", providerEntry({ id: "claude", enabled: false }));
    disabled.agents.push(recordOf({ id: "agent_1", provider: "claude", model: "sonnet" }));
    disabled.running.add("agent_1");
    const off = await createSlimeAgentService(disabled.deps).ensure({ providerId: "zai" });
    expect(off).toMatchObject({
      providerId: "claude",
      model: "sonnet",
      readiness: "provider-disabled",
    });
    expect(off.error).toBeNull();
  });

  test("a different provider replaces an agent with no turn under way", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", provider: "claude" }));
    const outcome = await createSlimeAgentService(h.deps).ensure({ providerId: "zai" });
    expect(h.archived).toEqual(["agent_1"]);
    expect(outcome.created).toBe(true);
    expect(outcome.providerId).toBe("zai");
    expect(h.createdAgents[0]!.config.provider).toBe("zai");
    expect(h.createdAgents[0]!.workspaceId).toBe("ws_1");
  });

  test("an error of a dependency answers error with agentId null, never a throw", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.deps.createWorkspace = async () => {
      throw new Error("the folder could not be created\nat somewhere");
    };
    const failed = await createSlimeAgentService(h.deps).ensure({});
    expect(failed).toMatchObject({
      agentId: null,
      workspaceId: null,
      created: false,
      readiness: "ready",
    });
    expect(failed.error).toBe("the folder could not be created");

    const broken = await harness();
    broken.providers.set("zai", providerEntry());
    broken.deps.providers = async () => {
      throw new Error("the registry is closed");
    };
    const refused = await createSlimeAgentService(broken.deps).ensure({});
    expect(refused.agentId).toBeNull();
    expect(refused.error).toBe("the registry is closed");
    expect(refused.readiness).toBe("provider-missing");
  });

  test("the folder and its three files exist after the first call, refused or not", async () => {
    const h = await harness();
    await createSlimeAgentService(h.deps).ensure({});
    const dir = path.join(h.paseoHome, "slime");
    for (const file of ["AGENTS.md", "CLAUDE.md", "MEMORY.md"]) {
      await expect(access(path.join(dir, file))).resolves.toBeUndefined();
    }
  });

  test("a refused request is answered with a sentence that says what the agent stays on", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry({ models: [modelOf()] }));
    h.agents.push(recordOf({ id: "agent_1" }));
    const outcome = await createSlimeAgentService(h.deps).ensure({
      model: "nope",
      approvals: "ask",
    });
    // The agent keeps what it has, the answer keeps its own readiness, and the error says
    // the cause of the refusal and what stays.
    expect(outcome).toMatchObject({
      agentId: "agent_1",
      created: false,
      providerId: "zai",
      model: "glm-5.4",
      approvals: "full",
      readiness: "ready",
    });
    expect(outcome.error).toContain("does not serve that model");
    expect(outcome.error).toContain("stays on zai / glm-5.4");
    expect(h.archived).toHaveLength(0);
    expect(h.updatedModels).toHaveLength(0);

    const ghost = await harness();
    ghost.providers.set("zai", providerEntry());
    ghost.agents.push(recordOf({ id: "agent_1" }));
    const missing = await createSlimeAgentService(ghost.deps).ensure({ providerId: "ghost" });
    expect(missing.agentId).toBe("agent_1");
    expect(missing.error).toContain("No provider of that id stands on this host");
    expect(missing.error).toContain("stays on zai / glm-5.4");
    expect(ghost.archived).toHaveLength(0);
  });

  test("an orphan that cannot be archived is reported and the request goes on", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(
      recordOf({ id: "agent_orphan", createdAt: "2026-01-01T00:00:00.000Z" }),
      recordOf({ id: "agent_new", createdAt: "2026-02-01T00:00:00.000Z" }),
    );
    h.deps.archiveAgent = async (agentId) => {
      if (agentId === "agent_orphan") {
        throw new Error("the store refused the archive");
      }
      h.archived.push(agentId);
    };
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    // The record itself is fine: it is answered, with the sentence of the orphan beside it.
    expect(outcome.agentId).toBe("agent_new");
    expect(outcome.created).toBe(false);
    expect(outcome.error).toContain("agent_orphan could not be archived");
    expect(outcome.error).toContain("the store refused the archive");
    expect(h.updatedModels).toHaveLength(0);
    expect(h.createdAgents).toHaveLength(0);
  });

  test("a record without a model keeps null: the default settles a creation only", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", model: null }));
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    expect(outcome).toMatchObject({
      agentId: "agent_1",
      model: null,
      created: false,
      readiness: "ready",
    });
    expect(h.updatedModels).toHaveLength(0);
    expect(h.archived).toHaveLength(0);

    // A replace with no model asked still builds the new agent on the default.
    const replacing = await harness();
    replacing.providers.set("zai", providerEntry());
    replacing.agents.push(
      recordOf({
        id: "agent_1",
        model: null,
        provider: "claude",
        metadata: { slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION } },
      }),
    );
    const replaced = await createSlimeAgentService(replacing.deps).ensure({ providerId: "zai" });
    expect(replaced.created).toBe(true);
    expect(replaced.model).toBe("glm-5.4");
    expect(replacing.createdAgents[0]!.config.model).toBe("glm-5.4");
  });

  test("a turn starting while the stand is built is never cancelled", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1" }));
    let runningReads = 0;
    h.deps.isRunning = async (agentId) => {
      runningReads += 1;
      // False when the settle reads it, true again right before the archive.
      return agentId === "agent_1" && runningReads > 1;
    };
    const outcome = await createSlimeAgentService(h.deps).ensure({ approvals: "ask" });
    expect(outcome.agentId).toBe("agent_1");
    expect(outcome.created).toBe(false);
    expect(h.archived).toHaveLength(0);
    expect(h.createdAgents).toHaveLength(0);
  });

  test("an alias already settled on its id moves nothing", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry({ models: [modelOf({ aliases: ["glm"] })] }));
    h.agents.push(recordOf({ id: "agent_1", model: "glm-5.4" }));
    const outcome = await createSlimeAgentService(h.deps).ensure({ model: "glm" });
    expect(outcome).toMatchObject({
      agentId: "agent_1",
      model: "glm-5.4",
      created: false,
      readiness: "ready",
    });
    expect(h.updatedModels).toHaveLength(0);
    expect(h.archived).toHaveLength(0);
    expect(h.createdAgents).toHaveLength(0);
  });
});
