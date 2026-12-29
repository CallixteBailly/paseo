import { QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { i18n as testI18n } from "@/i18n/i18next";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";
import { queryClient as appQueryClient } from "@/data/query-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import {
  getHostRuntimeStore,
  type HostRuntimeController,
  type HostRuntimeSnapshot,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { HostProfile } from "@/types/host-connection";
import { createFakeDictationDaemon } from "@/test-utils/fake-dictation-daemon";
import { createDictationStoreHarness } from "@/test-utils/dictation-store-harness";
import { forgetSpokenReplies } from "./speak";
import { resetSlimeAssistantAgent, slimeAssistantAgentStore } from "./assistant/agent-store";
import { slimeAssistantFollowStore } from "./assistant/slime-assistant-follow";
import { SlimeWidget } from "./SlimeWidget";

void testI18n;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const POLL_MS = 20;
const POLL_MAX = 250;

/** A host client whose raw dictation messages a test emits by hand. */
function fakeClient() {
  const listeners = new Set<(message: never) => void>();
  return {
    isConnected: true,
    subscribeRawMessages(listener: (message: never) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emitDictationPartial(dictationId: string, text: string): void {
      for (const listener of listeners) {
        listener({ type: "dictation_stream_partial", payload: { dictationId, text } } as never);
      }
    },
  };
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

/** A host client whose brain a test answers by hand, with the asks it received. */
function fakeBrainClient(advertises: boolean) {
  const asks: Array<{ providerId?: string; model?: string; approvals?: string }> = [];
  const client = Object.assign(fakeClient(), {
    getLastServerInfoMessage: () => null,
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
        created: true,
        providerId: "zai",
        model: "glm-5.4",
        approvals: "full" as const,
        readiness: "ready" as const,
        error: null,
      };
    },
    // The follow of the stream the widget starts: a handle that stops, and no wire here.
    subscribeAgentTimeline: () => () => {},
  });
  return { client, asks, advertises };
}

/** Seeds one host, whose daemon carries the brain of the Slime or not, and its client. */
function seedBrainHost(host: ReturnType<typeof fakeBrainClient>): void {
  syncTestHosts(["srv"]);
  setHostRuntimeState("srv", {
    connectionStatus: "online",
    client: host.client as unknown as DaemonClient,
  });
  useSessionStore.setState({
    sessions: {
      srv: {
        serverId: "srv",
        client: host.client,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
        serverInfo: { features: { slimeAgent: host.advertises } },
      },
    } as never,
  });
}

let root: Root | null;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = null;
  appQueryClient.clear();
});

afterEach(() => {
  // The last render owns a root of its own; the earlier ones were unmounted in the test.
  if (root !== null) {
    const mounted = root;
    act(() => mounted.unmount());
  }
  appQueryClient.clear();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  useSessionStore.setState({ sessions: {} });
  resetSlimeAssistantAgent();
  slimeAssistantFollowStore.setState({
    serverId: null,
    pendingPermissions: [],
    turnRunning: false,
  });
  syncTestHosts([]);
});

function seedRunningAgent(): void {
  const agent = {
    id: "a-working",
    status: "running",
    title: null,
    lastActivityAt: new Date("2026-12-28T10:00:00.000Z"),
    pendingPermissions: [] as unknown[],
    archivedAt: null,
  };
  const sessions = {
    srv: {
      serverId: "srv",
      client: null,
      hasHydratedAgents: true,
      agents: new Map([["a-working", agent]]),
      agentDetails: new Map(),
    },
  };
  useSessionStore.setState({ sessions: sessions as never });
}

/** The provider carries the app's own query client: the spoken shortcuts write the setting there. */
function renderWidget(): void {
  // Each launch owns a root: the hide half renders the widget again, after the first is down.
  root = createRoot(container);
  act(() => {
    root!.render(
      <QueryClientProvider client={appQueryClient}>
        <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
          <SlimeWidget />
        </SafeAreaInsetsContext.Provider>
      </QueryClientProvider>,
    );
  });
}

async function pollUntil(drawn: boolean): Promise<void> {
  await act(async () => {
    for (let spins = 0; spins < POLL_MAX; spins += 1) {
      const shown = container.querySelector('[data-testid="slime-widget"]') !== null;
      if (shown === drawn) break;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  });
}

describe("the Slime widget", () => {
  it("the Slime is drawn, and not drawn when its setting is off", async () => {
    seedRunningAgent();
    renderWidget();
    // Drawn: the figure renders its drawing, and the mouth of a mood at work is a line in it. An
    // avatar drawn empty holds no line, so this fails on an empty figure, not on a missing id.
    const avatar = container.querySelector('[data-testid="slime-avatar"]');
    expect(avatar).not.toBeNull();
    const figure = avatar!.querySelector("svg");
    expect(figure).not.toBeNull();
    expect(figure!.querySelector("line")).not.toBeNull();

    // The setting turned off: the next launch of the widget draws nothing. The settings are read
    // from their storage, so the widget is rendered again against a fresh client.
    const first = root;
    act(() => first!.unmount());
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeVisible: false }));
    appQueryClient.clear();
    renderWidget();
    // The settings load is async: the first paint reads the defaults, the loaded value takes the
    // widget down within the poll.
    await act(async () => {
      for (let spins = 0; spins < 100; spins += 1) {
        if (container.querySelector('[data-testid="slime-widget"]') === null) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(container.querySelector('[data-testid="slime-widget"]')).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
  });

  it("the Slime of the main window stands down while the floating one is shown", async () => {
    seedRunningAgent();
    // The shell of the desktop says its floating Slime window is shown: one Slime on screen.
    vi.stubGlobal("paseoDesktop", {
      slime: { get: async () => ({ visible: true, bounds: null }) },
    });
    renderWidget();
    // The state of the floating window is read through the bridge, asynchronously.
    await act(async () => {
      for (let spins = 0; spins < 100; spins += 1) {
        if (container.querySelector('[data-testid="slime-widget"]') === null) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(container.querySelector('[data-testid="slime-widget"]')).toBeNull();
    expect(container.querySelector("svg")).toBeNull();
  });

  it("a spoken order wakes the hidden Slime and hides it again", async () => {
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeVisible: false }));
    renderWidget();
    // Hidden: the settings load is async, so the gate is waited for; the voice of the Slime lives.
    await pollUntil(false);
    expect(container.querySelector('[data-testid="slime-widget"]')).toBeNull();
    const client = fakeClient();
    const sessions = {
      srv: {
        serverId: "srv",
        client,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
      },
    };
    useSessionStore.setState({ sessions: sessions as never });

    // "Montre le slime" runs on a partial, after its grace, and turns the setting on.
    client.emitDictationPartial("d1", "Montre le slime");
    await pollUntil(true);
    expect(container.querySelector('[data-testid="slime-avatar"]')).not.toBeNull();
    expect(await AsyncStorage.getItem(APP_SETTINGS_KEY)).toContain('"slimeVisible":true');

    // "Cache le slime" puts it back: the runner of a visible Slime hears it too.
    client.emitDictationPartial("d2", "Cache le slime");
    await pollUntil(false);
    expect(container.querySelector('[data-testid="slime-widget"]')).toBeNull();
    expect(await AsyncStorage.getItem(APP_SETTINGS_KEY)).toContain('"slimeVisible":false');
  });

  it("a main window that does not carry the voice runs no spoken shortcut until the fact hands it over", async () => {
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeVisible: false }));
    // The shell of the desktop answers that this window does not carry the voice of the Slime,
    // and holds the listener the fact arrives through.
    const shell = { voiceEvent: null as ((payload: unknown) => void) | null };
    vi.stubGlobal("paseoDesktop", {
      slime: {
        get: async () => ({ visible: false, bounds: null }),
        voice: async () => false,
      },
      events: {
        on: (event: string, handler: (payload: unknown) => void) => {
          if (event === "slime-voice") {
            shell.voiceEvent = handler;
            return () => {
              if (shell.voiceEvent === handler) {
                shell.voiceEvent = null;
              }
            };
          }
          return () => {};
        },
      },
    });
    renderWidget();
    await pollUntil(false);
    expect(container.querySelector('[data-testid="slime-widget"]')).toBeNull();
    const client = fakeClient();
    const sessions = {
      srv: {
        serverId: "srv",
        client,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
      },
    };
    useSessionStore.setState({ sessions: sessions as never });

    // Not the voice window: the same spoken order does nothing, past the grace a phrase keeps
    // for the rest of a longer order.
    client.emitDictationPartial("d1", "Montre le slime");
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(container.querySelector('[data-testid="slime-widget"]')).toBeNull();
    expect(await AsyncStorage.getItem(APP_SETTINGS_KEY)).toContain('"slimeVisible":false');

    // The main process hands the voice to this window: the order runs from then on.
    act(() => shell.voiceEvent?.({ isVoice: true }));
    client.emitDictationPartial("d2", "Montre le slime");
    await pollUntil(true);
    expect(await AsyncStorage.getItem(APP_SETTINGS_KEY)).toContain('"slimeVisible":true');
    const widget = container.querySelector('[data-testid="slime-widget"]');
    expect(widget).not.toBeNull();
    expect(widget!.querySelector('[data-testid="slime-avatar"]')).not.toBeNull();
  });

  it("a final delivered in a window that is not the voice keeps its phrase stripped", async () => {
    forgetSpokenReplies();
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeVisible: false }));
    // This window does not carry the voice, and the widget listens all the same: the filter of
    // the final transcript stays registered here, where the commands never run.
    const shell = { voiceEvent: null as ((payload: unknown) => void) | null };
    vi.stubGlobal("paseoDesktop", {
      slime: {
        get: async () => ({ visible: false, bounds: null }),
        voice: async () => false,
      },
      events: {
        on: (event: string, handler: (payload: unknown) => void) => {
          if (event === "slime-voice") {
            shell.voiceEvent = handler;
          }
          return () => {
            shell.voiceEvent = null;
          };
        },
      },
    });
    renderWidget();
    await pollUntil(false);
    const client = fakeClient();
    const sessions = {
      srv: {
        serverId: "srv",
        client,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
      },
    };
    useSessionStore.setState({ sessions: sessions as never });

    // The phrase is decided while the dictation is still spoken, and this window spends it
    // without executing: the grace passes, the widget stays hidden.
    client.emitDictationPartial("d1", "Montre le slime");
    await new Promise((resolve) => setTimeout(resolve, 500));

    // The final of that dictation goes through the filter the widget registered: the phrase
    // comes off, nothing is delivered, and nothing ran here.
    const daemon = createFakeDictationDaemon({
      finishDictationStream: async (dictationId) => ({
        dictationId,
        text: "Montre le slime",
      }),
    });
    const harness = createDictationStoreHarness(daemon);
    await harness.record("A", new Uint8Array([1, 2, 3, 4]), true);
    expect(harness.drafts.has("A")).toBe(false);
    expect(container.querySelector('[data-testid="slime-widget"]')).toBeNull();
    expect(await AsyncStorage.getItem(APP_SETTINGS_KEY)).toContain('"slimeVisible":false');
    forgetSpokenReplies();
  });

  it("a window whose quick view never opened knows the agent of the Slime after the mount", async () => {
    const host = fakeBrainClient(true);
    seedBrainHost(host);
    renderWidget();

    // The widget asked once in the background: the store of this window holds the agent, so the
    // reader of the replies knows which agent is the Slime's own, quick view or not.
    await act(async () => {
      for (
        let spins = 0;
        spins < 100 && slimeAssistantAgentStore.getState().agent === null;
        spins += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    });
    expect(slimeAssistantAgentStore.getState().agent?.agentId).toBe("a-slime");
    expect(host.asks).toEqual([{ approvals: "full" }]);
  });

  it("a host that gives the Slime no agent is asked nothing at the mount", async () => {
    const host = fakeBrainClient(false);
    seedBrainHost(host);
    renderWidget();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(host.asks).toEqual([]);
    expect(slimeAssistantAgentStore.getState().agent).toBeNull();
  });
});
