import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient as appQueryClient } from "@/data/query-client";
import { useSchedules } from "@/hooks/use-schedules";
import { defaultHostAppearance } from "@/hosts/appearance";
import { schedulesQueryBaseKey } from "@/schedules/aggregated-schedules";
import {
  getHostRuntimeStore,
  type HostRuntimeController,
  type HostRuntimeSnapshot,
} from "@/runtime/host-runtime";
import type { HostProfile } from "@/types/host-connection";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { SLIME_SURFACE_REFETCH_MS, SlimeWidget } from "./SlimeWidget";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SERVER_ID = "srv-surface-schedules";
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

const SCHEDULE: ScheduleSummary = {
  id: "sch-1",
  name: "Nightly check",
  prompt: "Check the nightly run",
  cadence: { type: "cron", expression: "0 8 * * *" },
  target: { type: "agent", agentId: "11111111-1111-4111-8111-111111111111" },
  status: "active",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  nextRunAt: "2026-12-09T16:00:00.000Z",
  lastRunAt: "2026-12-08T16:00:00.000Z",
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
};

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

/** A host client whose schedule reads count themselves. */
function countingScheduleClient(counter: { reads: number }): DaemonClient {
  const client = new DaemonClient({
    url: "ws://127.0.0.1:1/slime-surface-browser-test",
    clientId: "slime-surface-browser-test",
    reconnect: { enabled: false },
  });
  Object.assign(client, {
    scheduleList: async () => {
      counter.reads += 1;
      return { error: null, schedules: [SCHEDULE] };
    },
  });
  return client;
}

/** The one schedule query of the seeded host, with the interval its options carry. */
function scheduleQueryInterval(): unknown {
  const queries = appQueryClient
    .getQueryCache()
    .findAll({ queryKey: [...schedulesQueryBaseKey, SERVER_ID] });
  const query = queries[0];
  if (!query) {
    return undefined;
  }
  return (query.options as { refetchInterval?: unknown }).refetchInterval;
}

let root: Root | null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = null;
  appQueryClient.clear();
  syncTestHosts([SERVER_ID]);
});

afterEach(() => {
  if (root !== null) {
    const mounted = root;
    act(() => mounted.unmount());
  }
  appQueryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  syncTestHosts([]);
});

/** Mounts a node on a fresh root of the host, and answers that root for the caller. */
function mountNode(node: React.ReactElement): Root {
  const current = createRoot(host);
  root = current;
  act(() => current.render(node));
  return current;
}

function surfaceNode(counter: { reads: number }, quickViewOpenAtMount = false): React.ReactElement {
  setHostRuntimeState(SERVER_ID, {
    connectionStatus: "online",
    client: countingScheduleClient(counter),
  });
  return (
    <QueryClientProvider client={appQueryClient}>
      <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
        <SlimeWidget surface quickViewOpenAtMount={quickViewOpenAtMount} />
      </SafeAreaInsetsContext.Provider>
    </QueryClientProvider>
  );
}

describe("the schedules of the surface of the floating window", () => {
  it("reads again on the interval it is given, and once only without one", async () => {
    const withInterval = { reads: 0 };
    const withoutInterval = { reads: 0 };

    function Probe({ intervalMs }: { intervalMs?: number }): null {
      useSchedules({ refetchIntervalMs: intervalMs });
      return null;
    }

    setHostRuntimeState(SERVER_ID, {
      connectionStatus: "online",
      client: countingScheduleClient(withInterval),
    });
    const first = mountNode(
      <QueryClientProvider client={appQueryClient}>
        <Probe intervalMs={80} />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(withInterval.reads).toBeGreaterThanOrEqual(2);
    act(() => first.unmount());
    appQueryClient.clear();

    setHostRuntimeState(SERVER_ID, {
      connectionStatus: "online",
      client: countingScheduleClient(withoutInterval),
    });
    mountNode(
      <QueryClientProvider client={appQueryClient}>
        <Probe />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    const read = withoutInterval.reads;
    expect(read).toBeGreaterThanOrEqual(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(withoutInterval.reads).toBe(read);
  });

  it("the surface carries the bounded interval and a window of a main window carries none", async () => {
    const counter = { reads: 0 };
    const first = mountNode(surfaceNode(counter));
    // The initial read happens on mount; the interval itself is what the query carries.
    await act(async () => {
      for (let spins = 0; spins < 100 && counter.reads === 0; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(counter.reads).toBeGreaterThanOrEqual(1);
    expect(scheduleQueryInterval()).toBe(SLIME_SURFACE_REFETCH_MS);
    act(() => first.unmount());
    appQueryClient.clear();

    setHostRuntimeState(SERVER_ID, {
      connectionStatus: "online",
      client: countingScheduleClient(counter),
    });
    mountNode(
      <QueryClientProvider client={appQueryClient}>
        <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
          <SlimeWidget />
        </SafeAreaInsetsContext.Provider>
      </QueryClientProvider>,
    );
    await act(async () => {
      for (let spins = 0; spins < 100 && counter.reads === 0; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(counter.reads).toBeGreaterThanOrEqual(1);
    expect(scheduleQueryInterval()).toBeUndefined();
  });

  it("reads no more once the read is unmounted", async () => {
    const counter = { reads: 0 };

    function Probe(): null {
      useSchedules({ refetchIntervalMs: 80 });
      return null;
    }

    setHostRuntimeState(SERVER_ID, {
      connectionStatus: "online",
      client: countingScheduleClient(counter),
    });
    const mounted = mountNode(
      <QueryClientProvider client={appQueryClient}>
        <Probe />
      </QueryClientProvider>,
    );
    await act(async () => {
      for (let spins = 0; spins < 100 && counter.reads < 2; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
    });
    expect(counter.reads).toBeGreaterThanOrEqual(2);
    act(() => mounted.unmount());
    const afterUnmount = counter.reads;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(counter.reads).toBe(afterUnmount);
  });

  it("draws its quick view inside the window, under the Slime", async () => {
    // The size of the floating window, laid out as its screen is.
    Object.assign(host.style, {
      width: "360px",
      height: "440px",
      display: "flex",
      flexDirection: "column",
    });
    const counter = { reads: 0 };
    const mounted = mountNode(surfaceNode(counter, true));
    void mounted;
    await act(async () => {
      for (let spins = 0; spins < 100 && counter.reads === 0; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });

    const panel = host.querySelector('[data-testid="slime-quick-view"]');
    expect(panel).not.toBeNull();
    const frame = host.getBoundingClientRect();
    const drawn = panel!.getBoundingClientRect();
    const slime = host.querySelector('[data-testid="slime-avatar"]')!.getBoundingClientRect();
    expect(drawn.height).toBeGreaterThan(40);
    expect(drawn.top).toBeGreaterThanOrEqual(slime.bottom);
    expect(drawn.bottom).toBeLessThanOrEqual(frame.bottom);
    expect(drawn.left).toBeGreaterThanOrEqual(frame.left);
    expect(drawn.right).toBeLessThanOrEqual(frame.right);
  });
});

describe("the quick view of the surface and the size of its window", () => {
  interface Shell {
    asked: boolean[];
    visibilityHandlers: Set<(payload: unknown) => void>;
    visible: boolean;
  }

  /** The shell of the desktop, whose quick view state and visibility a test drives. */
  function stubShell(): Shell {
    const shell: Shell = { asked: [], visibilityHandlers: new Set(), visible: true };
    vi.stubGlobal("paseoDesktop", {
      slime: {
        get: async () => ({ visible: shell.visible, bounds: null }),
        setQuickViewOpen: async (open: boolean) => {
          shell.asked.push(open);
          return true;
        },
      },
      events: {
        on: (event: string, handler: (payload: unknown) => void) => {
          if (event === "slime-visibility") {
            shell.visibilityHandlers.add(handler);
          }
          return () => {
            shell.visibilityHandlers.delete(handler);
          };
        },
      },
    });
    return shell;
  }

  it("asks the bridge once for the quick view that stands open at the mount", async () => {
    const shell = stubShell();
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter, true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(shell.asked).toEqual([true]);
  });

  it("asks nothing in a main window", async () => {
    const shell = stubShell();
    const counter = { reads: 0 };
    setHostRuntimeState(SERVER_ID, {
      connectionStatus: "online",
      client: countingScheduleClient(counter),
    });
    mountNode(
      <QueryClientProvider client={appQueryClient}>
        <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
          <SlimeWidget quickViewOpenAtMount />
        </SafeAreaInsetsContext.Provider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(shell.asked).toEqual([]);
  });

  it("closes the quick view when the surface is hidden", async () => {
    const shell = stubShell();
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter, true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(shell.asked).toEqual([true]);

    // The floating window hides: the renderers are told, and the quick view closes.
    shell.visible = false;
    await act(async () => {
      for (const handler of shell.visibilityHandlers) {
        handler({ visible: false });
      }
    });
    expect(shell.asked).toEqual([true, false]);
  });
});
