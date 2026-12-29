import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { clearAsyncStorageStub } from "../../../../test-stubs/async-storage";
import { createRegistriesRoot } from "@/core-actions/testing";
import { queryClient as appQueryClient } from "@/data/query-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import {
  getHostRuntimeStore,
  type HostRuntimeController,
  type HostRuntimeSnapshot,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { HostProfile } from "@/types/host-connection";
import { resetSlimeAssistantAgent, slimeAssistantAgentStore } from "@/slime/assistant/agent-store";
import { slimeAssistantFollowStore } from "@/slime/assistant/slime-assistant-follow";
import { SlimeAssistantBlock } from "./slime-assistant-block";

void React;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** A host client a test answers by hand: the brain of the Slime and its providers. */
function fakeDaemon() {
  const asks: Array<{ providerId?: string; model?: string; approvals?: string }> = [];
  const client = new DaemonClient({
    url: "ws://127.0.0.1:1/slime-assistant-block-browser-test",
    clientId: "slime-assistant-block-browser-test",
    reconnect: { enabled: false },
  });
  Object.assign(client, {
    getLastServerInfoMessage: () => null,
    // The follow of the stream the block's ask starts: a handle that stops, and no wire here.
    subscribeAgentTimeline: () => () => {},
    slimeAgentEnsure: async (input: {
      providerId?: string;
      model?: string;
      approvals?: string;
    }) => {
      asks.push(input);
      return {
        requestId: "ensure-1",
        agentId: "a-slime",
        workspaceId: "ws-slime",
        created: false,
        providerId: input.providerId ?? "zai",
        model: input.model ?? "glm-5.4",
        approvals: input.approvals ?? "full",
        readiness: "ready" as const,
        error: null,
      };
    },
    getProvidersSnapshot: async () => ({
      requestId: "snapshot-1",
      generatedAt: "2026-12-29T12:00:00.000Z",
      entries: [
        {
          provider: "zai",
          status: "ready" as const,
          enabled: true,
          label: "Zai",
          models: [
            { provider: "zai", id: "glm-5.4", label: "GLM 5.4", isSelectable: true },
            { provider: "zai", id: "glm-5-air", label: "GLM 5 Air", isSelectable: true },
          ],
        },
      ],
    }),
  });
  return { client, asks };
}

function syncTestHosts(serverIds: readonly string[]): void {
  const store = getHostRuntimeStore() as unknown as {
    setHostsAndSync: (hosts: HostProfile[]) => void;
    markHostRegistryLoaded: () => void;
  };
  store.setHostsAndSync(
    serverIds.map((serverId) => ({
      serverId,
      label: "Local",
      appearance: defaultHostAppearance(),
      lifecycle: {},
      connections: [],
      preferredConnectionId: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    })),
  );
  store.markHostRegistryLoaded();
}

function setHostRuntimeState(
  serverId: string,
  patch: Partial<Omit<HostRuntimeSnapshot, "serverId" | "clientGeneration">>,
): void {
  const controllers = (
    getHostRuntimeStore() as unknown as { controllers: Map<string, HostRuntimeController> }
  ).controllers;
  const controller = controllers.get(serverId);
  if (!controller) throw new Error(`Missing controller for ${serverId}`);
  (
    controller as unknown as {
      updateSnapshot: (
        next: Partial<Omit<HostRuntimeSnapshot, "serverId" | "clientGeneration">>,
      ) => void;
    }
  ).updateSnapshot(
    patch.connectionStatus === "online" && patch.lastOnlineAt === undefined
      ? { ...patch, lastOnlineAt: new Date().toISOString() }
      : patch,
  );
}

function seedHost(daemon: ReturnType<typeof fakeDaemon>, features: Record<string, boolean>): void {
  syncTestHosts(["srv"]);
  setHostRuntimeState("srv", { connectionStatus: "online", client: daemon.client });
  useSessionStore.setState({
    sessions: {
      srv: {
        serverId: "srv",
        client: daemon.client,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
        serverInfo: { features },
      },
    } as never,
  });
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  host.style.width = "640px";
  document.body.appendChild(host);
  root = createRegistriesRoot(host);
  appQueryClient.clear();
});

afterEach(() => {
  act(() => root.unmount());
  appQueryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
  clearAsyncStorageStub();
  useSessionStore.setState({ sessions: {} });
  resetSlimeAssistantAgent();
  slimeAssistantFollowStore.setState({
    serverId: null,
    pendingPermissions: [],
    turnRunning: false,
  });
  syncTestHosts([]);
});

function render(node: React.ReactElement): void {
  act(() => root.render(<QueryClientProvider client={appQueryClient}>{node}</QueryClientProvider>));
}

/** Reads the settings the block wrote, as their storage holds them. */
async function storedSettings(): Promise<Record<string, unknown>> {
  const raw = await AsyncStorage.getItem("@paseo:app-settings");
  return raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
}

async function waitToSee(find: () => Element | null): Promise<Element> {
  let found: Element | null = null;
  await act(async () => {
    for (let spins = 0; spins < 200; spins += 1) {
      found = find();
      if (found !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });
  if (found === null) throw new Error("the block never drew what was waited for");
  return found;
}

/**
 * The distance in pixels from the bottom of the line of the brain to the top of the picker of
 * its provider: at least zero when the picker sits under that line. Null until both are drawn.
 */
function gapUnderBrainLine(): number | null {
  const row = host.querySelector('[data-testid="slime-assistant-model"]');
  const picker = host.querySelector('[data-testid="slime-assistant-provider"]');
  if (row === null || picker === null) return null;
  for (const element of row.querySelectorAll("*")) {
    if (element.children.length === 0 && element.textContent?.startsWith("Thinks with")) {
      return picker.getBoundingClientRect().top - element.getBoundingClientRect().bottom;
    }
  }
  return null;
}

describe("the settings of the brain of the Slime", () => {
  it("the replies of the sessions and the wake word write their keys", async () => {
    const daemon = fakeDaemon();
    seedHost(daemon, { slimeAgent: true, providersSnapshot: true });
    render(<SlimeAssistantBlock />);

    const replies = await waitToSee(() =>
      host.querySelector('[data-testid="slime-setting-read-session-replies"]'),
    );
    await act(async () => {
      await page.getByRole("switch", { name: "The replies of the sessions" }).click();
    });
    await expect.poll(async () => (await storedSettings()).slimeReadSessionReplies).toBe(true);
    await act(async () => {
      await page.getByRole("switch", { name: "The replies of the sessions" }).click();
    });
    await expect.poll(async () => (await storedSettings()).slimeReadSessionReplies).toBe(false);

    const wake = host.querySelector('[data-testid="slime-setting-wake-word"]');
    expect(wake).not.toBeNull();
    expect(replies).not.toBeNull();
    await act(async () => {
      await page.getByRole("switch", { name: "The wake word" }).click();
    });
    await expect.poll(async () => (await storedSettings()).slimeWakeWord).toBe(true);
    // The wake word changes no agent: it only stored its value, and no ask went out for it.
    expect(daemon.asks).toEqual([{ approvals: "full" }]);
  });

  it("the approvals write their key and reach the daemon at the next ask", async () => {
    const daemon = fakeDaemon();
    seedHost(daemon, { slimeAgent: true, providersSnapshot: true });
    render(<SlimeAssistantBlock />);

    await waitToSee(() => host.querySelector('[data-testid="slime-setting-approvals"]'));
    await act(async () => {
      await page
        .getByRole("button", { name: "The approvals of the Slime: Acts without asking" })
        .click();
    });
    await act(async () => {
      await page.getByText("Asks first", { exact: true }).click();
    });
    await expect.poll(async () => (await storedSettings()).slimeApprovals).toBe("ask");
    // The approvals are fixed at the creation of the agent: the ask went out with the new value.
    await expect.poll(() => daemon.asks.at(-1)?.approvals).toBe("ask");
    // And back: the ask carries the default over the agent the daemon holds.
    await act(async () => {
      await page.getByRole("button", { name: "The approvals of the Slime: Asks first" }).click();
    });
    await act(async () => {
      await page.getByText("Acts without asking", { exact: true }).click();
    });
    await expect.poll(async () => (await storedSettings()).slimeApprovals).toBe("full");
    await expect.poll(() => daemon.asks.at(-1)?.approvals).toBe("full");
  });

  it("the model of the Slime writes its provider and its model from what the host serves", async () => {
    // Wide enough for the two pickers to stand beside the label, were the row to let them.
    host.style.width = "760px";
    const daemon = fakeDaemon();
    seedHost(daemon, { slimeAgent: true, providersSnapshot: true });
    render(<SlimeAssistantBlock />);

    await waitToSee(() => host.querySelector('[data-testid="slime-assistant-provider"]'));
    // The pickers sit on their own line under the line of the brain, never beside its title.
    await expect
      .poll(() => {
        const gap = gapUnderBrainLine();
        // Nothing measured before the line of the brain is drawn: the poll keeps waiting.
        if (gap === null) throw new Error("the line is not drawn yet");
        return gap;
      })
      .toBeGreaterThanOrEqual(0);
    await act(async () => {
      await page.getByRole("button", { name: "Provider: The default of the daemon" }).click();
    });
    await act(async () => {
      await page.getByTestId("slime-assistant-provider-menu");
    });
    await act(async () => {
      await page.getByText("Zai", { exact: true }).click();
    });
    await expect.poll(async () => (await storedSettings()).slimeProviderId).toBe("zai");
    // The model was left alone at the change of provider: the daemon takes over.
    expect((await storedSettings()).slimeModel).toBe("");

    await act(async () => {
      await page.getByRole("button", { name: "Model: The default of the daemon" }).click();
    });
    await act(async () => {
      await page.getByTestId("slime-assistant-model-menu");
    });
    await act(async () => {
      await page.getByText("GLM 5 Air", { exact: true }).click();
    });
    await expect.poll(async () => (await storedSettings()).slimeModel).toBe("glm-5-air");
    // The ask of a change of model sends no approvals: the daemon keeps what the agent has.
    await expect
      .poll(() => daemon.asks.at(-1))
      .toEqual({
        providerId: "zai",
        model: "glm-5-air",
      });
    // The line says what the Slime thinks with, in the words the picker uses, then its sentence.
    expect(host.textContent).toContain("Thinks with Zai, model GLM 5 Air. A model answers");

    // The default entry picked back: the setting is emptied, and the ask carries no provider.
    await act(async () => {
      await page.getByRole("button", { name: "Provider: Zai" }).click();
    });
    await act(async () => {
      await page.getByTestId("slime-assistant-provider-menu");
    });
    await act(async () => {
      await page.getByText("The default of the daemon", { exact: true }).click();
    });
    await expect.poll(async () => (await storedSettings()).slimeProviderId).toBe("");
    // The ask of the default carries nothing: the provider and the model go out as nothing.
    await expect.poll(() => daemon.asks.at(-1)).toEqual({});
    await expect
      .poll(() => host.querySelector('[data-testid="slime-assistant-provider"]')?.textContent)
      .toContain("The default of the daemon");
  });

  it("a host that gives the Slime no agent draws the switches and no row of model", async () => {
    const daemon = fakeDaemon();
    seedHost(daemon, { providersSnapshot: true });
    render(<SlimeAssistantBlock />);

    await waitToSee(() => host.querySelector('[data-testid="slime-setting-read-session-replies"]'));
    expect(host.querySelector('[data-testid="slime-assistant-provider"]')).toBeNull();
    expect(host.querySelector('[data-testid="slime-assistant-model-picker"]')).toBeNull();
    expect(host.querySelector('[data-testid="slime-setting-approvals"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="slime-setting-wake-word"]')).not.toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    // Nothing was asked of a host that gives the Slime no agent.
    expect(daemon.asks).toEqual([]);
    expect(slimeAssistantAgentStore.getState().agent).toBeNull();
  });
});
