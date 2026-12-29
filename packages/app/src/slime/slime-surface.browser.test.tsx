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
import { useSessionStore } from "@/stores/session-store";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { SLIME_SPEECH_MAX_WIDTH } from "./SlimeSpeech";
import { SLIME_SURFACE_FIGURE_SIZE, SLIME_SURFACE_PAD } from "./slime-surface-geometry";
import {
  SLIME_SURFACE_REFETCH_MS,
  SLIME_SURFACE_SPEECH_MAX_WIDTH,
  SlimeWidget,
} from "./SlimeWidget";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SERVER_ID = "srv-surface-schedules";
const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
/** The closed window the desktop builds around the surface, in CSS pixels. */
const WINDOW_WIDTH = 236;
const WINDOW_HEIGHT = 244;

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
  return projectHostClient(counter, [SCHEDULE]);
}

/**
 * A host client that answers the given schedules, counting the reads, and one project: the
 * composer of the quick view then draws its project picker.
 */
function projectHostClient(counter: { reads: number }, schedules: readonly ScheduleSummary[]) {
  const client = new DaemonClient({
    url: "ws://127.0.0.1:1/slime-surface-browser-test",
    clientId: "slime-surface-browser-test",
    reconnect: { enabled: false },
  });
  Object.assign(client, {
    scheduleList: async () => {
      counter.reads += 1;
      return { error: null, schedules };
    },
    getProjectOverview: async () => ({
      error: null,
      projects: [{ projectId: "prj-1", rootPath: "/tmp/demo-project", displayName: "demo" }],
    }),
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
  useSessionStore.setState({ sessions: {} });
  syncTestHosts([]);
});

/** Mounts a node on a fresh root of the host, and answers that root for the caller. */
function mountNode(node: React.ReactElement): Root {
  const current = createRoot(host);
  root = current;
  act(() => current.render(node));
  return current;
}

function surfaceNode(
  counter: { reads: number },
  quickViewOpenAtMount = false,
  client: DaemonClient = countingScheduleClient(counter),
): React.ReactElement {
  setHostRuntimeState(SERVER_ID, {
    connectionStatus: "online",
    client,
  });
  return (
    <QueryClientProvider client={appQueryClient}>
      <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
        <SlimeWidget surface quickViewOpenAtMount={quickViewOpenAtMount} />
      </SafeAreaInsetsContext.Provider>
    </QueryClientProvider>
  );
}

/** Sizes the host like the closed window of the desktop, or like its open drawer. */
function sizeHostLikeWindow(width: number, height: number): void {
  Object.assign(host.style, {
    width: `${width}px`,
    height: `${height}px`,
    display: "flex",
    flexDirection: "column",
    position: "relative",
  });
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
});

describe("the drawer of the quick view on the surface", () => {
  /** The box of an element of the host, or a failure naming what was not drawn. */
  function boxOf(selector: string): DOMRect {
    const element = host.querySelector(selector);
    if (!element) throw new Error(`nothing drawn for ${selector}`);
    return element.getBoundingClientRect();
  }

  async function waitForReads(counter: { reads: number }): Promise<void> {
    await act(async () => {
      for (let spins = 0; spins < 100 && counter.reads === 0; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
  }

  it("draws its quick view above the figure, inside the window, at the width of the drawer", async () => {
    sizeHostLikeWindow(400, 500);
    const counter = { reads: 0 };
    const mounted = mountNode(surfaceNode(counter, true));
    void mounted;
    await waitForReads(counter);

    const frame = host.getBoundingClientRect();
    const figure = boxOf('[data-testid="slime-figure"]');
    const drawer = boxOf('[data-testid="slime-quick-view"]');
    expect(drawer.height).toBeGreaterThan(40);
    // Above the figure, which keeps its square at the bottom.
    expect(drawer.bottom).toBeLessThanOrEqual(figure.top + 1);
    expect(drawer.top).toBeGreaterThanOrEqual(frame.top);
    expect(drawer.left).toBeGreaterThanOrEqual(frame.left);
    expect(drawer.right).toBeLessThanOrEqual(frame.right);
    expect(drawer.width).toBeGreaterThanOrEqual(380);
  });

  /**
   * Mounts the surface with the drawer open, at the size of its grown window, with a host that
   * carries the projects and the given schedules, so the composer draws its project picker.
   */
  async function mountSurfaceWithProjects(
    counter: { reads: number },
    schedules: readonly ScheduleSummary[],
    agents: readonly { id: string; title: string }[] = [],
  ): Promise<DOMRect> {
    sizeHostLikeWindow(400, 560);
    useSessionStore.setState({
      sessions: {
        [SERVER_ID]: {
          serverId: SERVER_ID,
          client: null,
          hasHydratedAgents: true,
          agents: new Map(
            agents.map((agent) => [
              agent.id,
              {
                id: agent.id,
                status: "running",
                title: agent.title,
                lastActivityAt: new Date(),
                pendingPermissions: 0,
                archived: false,
              },
            ]),
          ),
          agentDetails: new Map(),
          serverInfo: { features: { projectManagement: true } },
        },
      } as never,
    });
    mountNode(surfaceNode(counter, true, projectHostClient(counter, schedules)));
    await waitForReads(counter);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    return boxOf('[data-testid="slime-quick-view"]');
  }

  it("keeps its composer inside the panel, its project picker with it", async () => {
    const counter = { reads: 0 };
    const panel = await mountSurfaceWithProjects(counter, [SCHEDULE]);
    // On the surface the panel's height is defined, which turns a zero flex basis into zero:
    // the composer is sized by its content, so nothing of it hangs below the panel.
    expect(boxOf('[data-testid="slime-quick-view-project-picker"]').top).toBeGreaterThanOrEqual(
      panel.top,
    );
    const input = boxOf('[data-testid="slime-quick-view"] input');
    expect(input.bottom).toBeLessThanOrEqual(panel.bottom);
    expect(input.right).toBeLessThanOrEqual(panel.right);
    expect(counter.reads).toBeGreaterThanOrEqual(1);
  });

  it("lets its lists scroll under long content, the composer where it is", async () => {
    const counter = { reads: 0 };
    const schedules = Array.from(
      { length: 8 },
      (_, index): ScheduleSummary => ({
        ...SCHEDULE,
        id: `sch-${index}`,
        name: `Check number ${index}`,
      }),
    );
    const agents = ["Agent one", "Agent two", "Agent three"].map((title, index) => ({
      id: `a-${index}`,
      title,
    }));
    sizeHostLikeWindow(400, 420);
    useSessionStore.setState({
      sessions: {
        [SERVER_ID]: {
          serverId: SERVER_ID,
          client: null,
          hasHydratedAgents: true,
          agents: new Map(
            agents.map((agent) => [
              agent.id,
              {
                id: agent.id,
                status: "running",
                title: agent.title,
                lastActivityAt: new Date(),
                pendingPermissions: 0,
                archived: false,
              },
            ]),
          ),
          agentDetails: new Map(),
          serverInfo: { features: { projectManagement: true } },
        },
      } as never,
    });
    mountNode(surfaceNode(counter, true, projectHostClient(counter, schedules)));
    await waitForReads(counter);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    const lists = host.querySelector('[data-testid="slime-quick-view"] > div');
    expect(lists).not.toBeNull();
    expect(lists!.scrollHeight).toBeGreaterThan(lists!.clientHeight);
    const panel = boxOf('[data-testid="slime-quick-view"]');
    const input = boxOf('[data-testid="slime-quick-view"] input');
    expect(input.bottom).toBeLessThanOrEqual(panel.bottom);
    expect(panel.bottom).toBeLessThanOrEqual(host.getBoundingClientRect().bottom);
  });
});

describe("the quick view of the surface and the size of its window", () => {
  interface Shell {
    asked: boolean[];
    heights: number[];
    visibilityHandlers: Set<(payload: unknown) => void>;
    visible: boolean;
  }

  /** The shell of the desktop, whose quick view state and visibility a test drives. */
  function stubShell(): Shell {
    const shell: Shell = { asked: [], heights: [], visibilityHandlers: new Set(), visible: true };
    vi.stubGlobal("paseoDesktop", {
      slime: {
        get: async () => ({ visible: shell.visible, bounds: null }),
        setQuickViewOpen: async (open: boolean) => {
          shell.asked.push(open);
          return true;
        },
        drawerHeight: async (height: number) => {
          shell.heights.push(height);
          return true;
        },
        dragBegin: async () => true,
        dragMove: async () => true,
        dragEnd: async () => true,
        setIgnoreMouseEvents: async () => true,
        contextMenu: async () => true,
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
    sizeHostLikeWindow(400, 500);
    mountNode(surfaceNode(counter, true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(shell.asked).toEqual([true]);
    // The drawer tells the bridge the content it measured, for the window to be sized by it.
    expect(shell.heights.length).toBeGreaterThanOrEqual(1);
    expect(shell.heights[0]).toBeGreaterThan(0);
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
    sizeHostLikeWindow(400, 500);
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

describe("the bands of the surface: figure, line of status and phrase bubble", () => {
  /** The box of an element of the host, or a failure naming what was not drawn. */
  function box(selector: string): DOMRect {
    const element = host.querySelector(selector);
    if (!element) throw new Error(`nothing drawn for ${selector}`);
    return element.getBoundingClientRect();
  }

  /** Waits until a phrase is drawn, and answers the bubble's box. */
  async function bubbleBox(): Promise<DOMRect> {
    await act(async () => {
      for (
        let spins = 0;
        spins < 100 && !host.querySelector('[data-testid="slime-speech"]');
        spins += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    return box('[data-testid="slime-speech"]');
  }

  it("draws the figure in its square of 128 at the bottom, and the line of status above it", async () => {
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    const frame = host.getBoundingClientRect();
    const figure = box('[data-testid="slime-figure"]');
    expect(figure.width).toBe(SLIME_SURFACE_FIGURE_SIZE);
    expect(Math.round(figure.height)).toBe(SLIME_SURFACE_FIGURE_SIZE);
    expect(Math.round(frame.bottom - figure.bottom)).toBe(SLIME_SURFACE_PAD);
    const status = box('[data-testid="slime-status-line"]');
    expect(Math.round(status.width)).toBe(220);
    expect(Math.round(status.height)).toBe(32);
    // The line of status stands over the figure, never on it.
    expect(status.bottom).toBeLessThanOrEqual(figure.top + 1);
  });

  it("words the line of status in the language of the app, with the dot of the mood", async () => {
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    const status = box('[data-testid="slime-status-line"]');
    const text = (
      host.querySelector('[data-testid="slime-status-line"]')!.textContent ?? ""
    ).trim();
    expect(text.length).toBeGreaterThan(0);
    // Ready, in the language the test runs in.
    expect(text).toBe("Ready");
    // The dot of the mood is drawn in the line.
    expect(status.width).toBeGreaterThan(0);
    expect(host.querySelector('[data-testid="slime-status-line"]')!.childElementCount).toBe(2);
  });

  it("on the surface the bubble folds at 150, above the line of status and the figure, never over them", async () => {
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));

    const bubble = await bubbleBox();
    const figure = box('[data-testid="slime-figure"]');
    const status = box('[data-testid="slime-status-line"]');
    expect(bubble.width).toBeLessThanOrEqual(SLIME_SURFACE_SPEECH_MAX_WIDTH);
    // Above the line of status, whose band the closed window reserves.
    expect(bubble.bottom).toBeLessThanOrEqual(status.top + 1);
    // The tail of the bubble points at the head of the figure: it is centred on the square.
    const centre = (bubble.left + bubble.right) / 2;
    expect(centre).toBeGreaterThanOrEqual(figure.left);
    expect(centre).toBeLessThanOrEqual(figure.right);
    // Nothing over the figure, nothing out of the window.
    expect(bubble.bottom).toBeLessThanOrEqual(figure.top + 1);
    expect(bubble.left).toBeGreaterThanOrEqual(0);
    expect(bubble.right).toBeLessThanOrEqual(WINDOW_WIDTH);
  });

  it("under a window too short for the stack, the bubble gives its room to the line of status", async () => {
    // A window cut to 232: the room above the figure (88) cannot hold bubble and status, so the
    // stack inverts and the bubble stands right over the figure.
    sizeHostLikeWindow(WINDOW_WIDTH, 232);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));

    const bubble = await bubbleBox();
    const figure = box('[data-testid="slime-figure"]');
    expect(bubble.bottom).toBeLessThanOrEqual(figure.top + 1);
    expect(bubble.top).toBeGreaterThanOrEqual(0);
  });

  it("in a main window it keeps the fold it always had", async () => {
    const counter = { reads: 0 };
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

    await bubbleBox();
    expect(getComputedStyle(host.querySelector('[data-testid="slime-speech"]')!).maxWidth).toBe(
      `${SLIME_SPEECH_MAX_WIDTH}px`,
    );
  });

  it("a long phrase folds at the width it is given and never leaves the window", async () => {
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));

    const bubble = await bubbleBox();
    expect(bubble.width).toBeLessThanOrEqual(SLIME_SURFACE_SPEECH_MAX_WIDTH);
    expect(bubble.left).toBeGreaterThanOrEqual(0);
    expect(bubble.right).toBeLessThanOrEqual(WINDOW_WIDTH);
  });
});
