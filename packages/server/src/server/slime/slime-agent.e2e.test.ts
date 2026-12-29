import { describe, expect, test } from "vitest";
import { access } from "node:fs/promises";
import path from "node:path";

import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import { SLIME_ASSISTANT_LABEL } from "@getpaseo/protocol/slime/agent";
import { SLIME_AGENT_PROMPT_VERSION } from "./slime-agent-prompt.js";

function sendRpc<TResponseType extends SessionOutboundMessage["type"]>(
  client: DaemonClient,
  message: SessionInboundMessage & { requestId: string },
  expectedType: TResponseType,
  timeoutMs = 20_000,
): Promise<Extract<SessionOutboundMessage, { type: TResponseType }>["payload"]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${expectedType} (${message.requestId})`));
    }, timeoutMs);
    const unsubscribe = client.subscribeRawMessages((outbound) => {
      if (outbound.type === "rpc_error" && outbound.payload.requestId === message.requestId) {
        clearTimeout(timer);
        unsubscribe();
        reject(new Error(outbound.payload.error));
        return;
      }
      if (outbound.type === expectedType && outbound.payload.requestId === message.requestId) {
        clearTimeout(timer);
        unsubscribe();
        resolve(
          outbound.payload as Extract<SessionOutboundMessage, { type: TResponseType }>["payload"],
        );
      }
    });
    clientSend(client, message);
  });
}

function clientSend(client: DaemonClient, message: SessionInboundMessage): void {
  (
    client as unknown as { sendSessionMessage(message: SessionInboundMessage): void }
  ).sendSessionMessage(message);
}

function connectTo(daemon: TestPaseoDaemon, clientId: string): DaemonClient {
  return new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.23.0",
    clientId,
  });
}

async function slimeAgentFilesExist(paseoHome: string): Promise<void> {
  const dir = path.join(paseoHome, "slime");
  for (const file of ["AGENTS.md", "CLAUDE.md", "MEMORY.md"]) {
    await expect(access(path.join(dir, file))).resolves.toBeUndefined();
  }
}

describe("the brain of the Slime over the daemon", () => {
  test("a daemon built without the service answers with an error and advertises nothing", async () => {
    const daemon = await createTestPaseoDaemon({ slimeAgentService: null });
    const client = connectTo(daemon, "clid_slime_brain_none");
    try {
      await client.connect();
      // The flag never promises an absent part: without the service it is not advertised.
      expect(client.getLastServerInfoMessage()?.features?.slimeAgent).toBeUndefined();
      const response = await sendRpc(
        client,
        { type: "slime.agent.ensure.request", requestId: "ensure-none", payload: {} },
        "slime.agent.ensure.response",
      );
      expect(response.agentId).toBeNull();
      expect(response.created).toBe(false);
      expect(response.error).toContain("unavailable");
    } finally {
      await client.close().catch(() => undefined);
      await daemon.close();
    }
  });

  test("a daemon without the provider of the Slime refuses and still builds its home", async () => {
    const daemon = await createTestPaseoDaemon({});
    const client = connectTo(daemon, "clid_slime_brain_a");
    try {
      await client.connect();
      // The daemon advertises the brain of the Slime: it always builds its service.
      expect(client.getLastServerInfoMessage()?.features?.slimeAgent).toBe(true);

      const response = await sendRpc(
        client,
        { type: "slime.agent.ensure.request", requestId: "ensure-a", payload: {} },
        "slime.agent.ensure.response",
      );
      expect(response).toEqual({
        requestId: "ensure-a",
        agentId: null,
        workspaceId: null,
        created: false,
        providerId: null,
        model: null,
        approvals: "full",
        readiness: "provider-missing",
        error: null,
      });
      // The refusal creates nothing, but the folder and its three files exist after the call.
      await slimeAgentFilesExist(daemon.paseoHome);
      const records = await daemon.daemon.agentStorage.listActive();
      expect(
        records.filter((record) => record.labels[SLIME_ASSISTANT_LABEL] !== undefined),
      ).toHaveLength(0);
    } finally {
      await client.close().catch(() => undefined);
      await daemon.close();
    }
  });

  test("a provider without its key refuses with key-missing and creates nothing", async () => {
    const daemon = await createTestPaseoDaemon({
      providerOverrides: {
        zai: {
          extends: "claude",
          label: "Z.AI",
          instanceSettings: { credentialSource: "api_key" },
        },
      },
    });
    const client = connectTo(daemon, "clid_slime_brain_b");
    try {
      await client.connect();
      const response = await sendRpc(
        client,
        { type: "slime.agent.ensure.request", requestId: "ensure-b", payload: {} },
        "slime.agent.ensure.response",
      );
      expect(response.readiness).toBe("key-missing");
      expect(response.agentId).toBeNull();
      expect(response.workspaceId).toBeNull();
      await slimeAgentFilesExist(daemon.paseoHome);
      const records = await daemon.daemon.agentStorage.listActive();
      expect(
        records.filter((record) => record.labels[SLIME_ASSISTANT_LABEL] !== undefined),
      ).toHaveLength(0);
    } finally {
      await client.close().catch(() => undefined);
      await daemon.close();
    }
  });

  test("a provider that needs no key creates the agent of the Slime, then finds it again", async () => {
    const daemon = await createTestPaseoDaemon({
      agentClients: createTestAgentClients(),
      providerOverrides: {
        zai: {
          extends: "claude",
          label: "Z.AI",
          models: [{ id: "glm-5.4", label: "GLM 5.4" }],
        },
      },
    });
    const client = connectTo(daemon, "clid_slime_brain_c");
    try {
      await client.connect();
      const first = await sendRpc(
        client,
        { type: "slime.agent.ensure.request", requestId: "ensure-c-1", payload: {} },
        "slime.agent.ensure.response",
      );
      expect(first.created).toBe(true);
      expect(first.readiness).toBe("ready");
      expect(first.error).toBeNull();
      expect(first.providerId).toBe("zai");
      expect(first.model).toBe("glm-5.4");
      expect(first.agentId).toBeTruthy();
      expect(first.workspaceId).toBeTruthy();

      // The agent is a background agent titled Slime, in the folder of the daemon, with the
      // label, the metadata and the policy of the Slime.
      const record = await daemon.daemon.agentStorage.get(first.agentId!);
      expect(record).not.toBeNull();
      expect(record!.labels).toMatchObject({ [SLIME_ASSISTANT_LABEL]: "true" });
      expect(record!.metadata).toMatchObject({
        slime: { approvals: "full", promptVersion: SLIME_AGENT_PROMPT_VERSION },
      });
      expect(record!.background).toBe(true);
      expect(record!.workspaceId).toBe(first.workspaceId);
      expect(record!.cwd).toBe(path.join(daemon.paseoHome, "slime"));
      expect(record!.config?.systemPrompt).toContain("You are the Slime");
      expect(record!.config?.toolPolicy?.preapproved.length).toBeGreaterThan(0);
      expect(record!.config?.toolPolicy?.unmatched).toBe("ask");
      await slimeAgentFilesExist(daemon.paseoHome);

      // The folder of the Slime owns no project: nothing of it shows in the list of projects.
      const overview = await sendRpc(
        client,
        { type: "project.overview.get.request", requestId: "projects-c" },
        "project.overview.get.response",
      );
      const slimeRoot = path.join(daemon.paseoHome, "slime");
      expect(overview.projects.some((project) => project.rootPath === slimeRoot)).toBe(false);

      // A second window asks the same question and finds the same agent, without creating.
      const second = await sendRpc(
        client,
        { type: "slime.agent.ensure.request", requestId: "ensure-c-2", payload: {} },
        "slime.agent.ensure.response",
      );
      expect(second).toEqual({
        requestId: "ensure-c-2",
        agentId: first.agentId,
        workspaceId: first.workspaceId,
        created: false,
        providerId: first.providerId,
        model: first.model,
        approvals: "full",
        readiness: "ready",
        error: null,
      });
    } finally {
      await client.close().catch(() => undefined);
      await daemon.close();
    }
  });
});
