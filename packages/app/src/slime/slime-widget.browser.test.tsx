import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { i18n as testI18n } from "@/i18n/i18next";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";
import { useSessionStore } from "@/stores/session-store";
import { SlimeWidget } from "./SlimeWidget";

void testI18n;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

let root: Root | null;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = null;
  queryClient = new QueryClient();
});

afterEach(() => {
  // The last render owns a root of its own; the earlier ones were unmounted in the test.
  if (root !== null) {
    const mounted = root;
    act(() => mounted.unmount());
  }
  queryClient.clear();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  useSessionStore.setState({ sessions: {} });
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

function renderWidget(): void {
  // Each launch owns a root: the hide half renders the widget again, after the first is down.
  root = createRoot(container);
  act(() => {
    root!.render(
      <QueryClientProvider client={queryClient}>
        <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
          <SlimeWidget />
        </SafeAreaInsetsContext.Provider>
      </QueryClientProvider>,
    );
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
    queryClient.clear();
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
});
