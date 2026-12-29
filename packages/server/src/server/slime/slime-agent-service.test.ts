import { describe, expect, test } from "vitest";
import { access } from "node:fs/promises";
import path from "node:path";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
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
  return { id: "zai", enabled: true, modelIds: null, instanceSettings: null, ...overrides };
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
  const createdWorkspaces: SlimeAgentWorkspaceInput[] = [];
  const createdAgents: SlimeAgentAgentInput[] = [];
  const updatedModels: Array<{ agentId: string; model: string }> = [];
  const archived: string[] = [];
  let nextWorkspace = 0;
  let nextAgent = 0;
  const deps: SlimeAgentServiceDeps = {
    providers: async (providerId) => providers.get(providerId) ?? null,
    listAgents: async () => [...agents],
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

  test("a model the provider does not serve gives model-missing, and a closed list it holds serves", async () => {
    const closed = await harness();
    closed.providers.set("zai", providerEntry({ modelIds: ["other"] }));
    const refused = await createSlimeAgentService(closed.deps).ensure({});
    expect(refused.readiness).toBe("model-missing");
    expect(refused.agentId).toBeNull();

    const serving = await harness();
    serving.providers.set("zai", providerEntry({ modelIds: ["glm-5.4"] }));
    const given = await createSlimeAgentService(serving.deps).ensure({});
    expect(given.readiness).toBe("ready");
    expect(given.model).toBe("glm-5.4");
    expect(given.created).toBe(true);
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

  test("the latest live agent carries the label when there are several", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(
      recordOf({ id: "agent_old", createdAt: "2026-01-01T00:00:00.000Z" }),
      recordOf({ id: "agent_new", createdAt: "2026-02-01T00:00:00.000Z" }),
      recordOf({
        id: "agent_archived",
        createdAt: "2026-03-01T00:00:00.000Z",
        archivedAt: "2026-03-02T00:00:00.000Z",
      }),
      recordOf({ id: "agent_closed", createdAt: "2026-04-01T00:00:00.000Z", lastStatus: "closed" }),
      recordOf({ id: "agent_foreign", createdAt: "2026-05-01T00:00:00.000Z", labels: {} }),
    );
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    expect(outcome.agentId).toBe("agent_new");
    expect(outcome.created).toBe(false);
    expect(h.createdAgents).toHaveLength(0);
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
        metadata: { slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION - 1 } },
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

  test("a different model on an idle agent is updated in place", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", model: "other" }));
    const outcome = await createSlimeAgentService(h.deps).ensure({});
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

  test("a running agent is left alone and the answer says what it runs with", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", model: "other", lastStatus: "running" }));
    const outcome = await createSlimeAgentService(h.deps).ensure({});
    expect(outcome).toMatchObject({ agentId: "agent_1", model: "other", created: false });
    expect(h.updatedModels).toHaveLength(0);
    expect(h.archived).toHaveLength(0);

    const foreignProvider = await harness();
    foreignProvider.providers.set("zai", providerEntry());
    foreignProvider.agents.push(
      recordOf({ id: "agent_1", provider: "claude", lastStatus: "running" }),
    );
    const left = await createSlimeAgentService(foreignProvider.deps).ensure({});
    expect(left).toMatchObject({ agentId: "agent_1", providerId: "claude", created: false });
    expect(foreignProvider.archived).toHaveLength(0);
  });

  test("a different provider replaces an idle agent with one on the provider asked for", async () => {
    const h = await harness();
    h.providers.set("zai", providerEntry());
    h.agents.push(recordOf({ id: "agent_1", provider: "claude" }));
    const outcome = await createSlimeAgentService(h.deps).ensure({});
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
});
