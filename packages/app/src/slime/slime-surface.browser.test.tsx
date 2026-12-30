import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { AVATAR_IDS, avatarClipsOf } from "@getpaseo/protocol/slime/chibis";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { QueryClientProvider } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient as appQueryClient } from "@/data/query-client";
import type { DesktopSlimeContextMenuTemplate } from "@/desktop/host";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";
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
import { setSlimeTalkForTests } from "./assistant/talk";
import { SLIME_TALK_TARGET, TALK_SILENCE_MS, TalkController } from "./assistant/talk-controller";
import {
  SLIME_SURFACE_FIGURE_SIZE,
  SLIME_SURFACE_GAP,
  SLIME_SURFACE_PAD,
} from "./slime-surface-geometry";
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

/** The surface of the companion in a window no host is connected to. */
function surfaceWithoutHost(): React.ReactElement {
  return (
    <QueryClientProvider client={appQueryClient}>
      <SafeAreaInsetsContext.Provider value={ZERO_INSETS}>
        <SlimeWidget surface />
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

interface Shell {
  asked: boolean[];
  heights: number[];
  ignoreCalls: boolean[];
  drags: string[];
  toggles: number;
  failedIgnore: boolean;
  visibilityHandlers: Set<(payload: unknown) => void>;
  commandHandlers: Set<(payload: unknown) => void>;
  /** The handlers of the talk of the machine, which the shortcut of the shell fires. */
  talkHandlers: Set<(payload: unknown) => void>;
  visible: boolean;
  /** The templates the renderer sent to the native menu, in the order it sent them. */
  templates: DesktopSlimeContextMenuTemplate[];
}

/**
 * The shell of the desktop, whose quick view state, visibility, hand and commands a test drives.
 * The pass-through is refused on Linux only: the platform is absent for the other platforms.
 * `menuClips` is the flag of the capability the shell declares for the two submenus of the
 * avatars: false reads as an older shell.
 */
function stubShell(
  options: {
    platform?: string;
    failIgnoreTrueOnce?: boolean;
    menuClips?: boolean;
    voiceWindow?: boolean;
  } = {},
): Shell {
  const shell: Shell = {
    asked: [],
    heights: [],
    ignoreCalls: [],
    drags: [],
    toggles: 0,
    failedIgnore: false,
    visibilityHandlers: new Set(),
    commandHandlers: new Set(),
    talkHandlers: new Set(),
    visible: true,
    templates: [],
  };
  vi.stubGlobal("paseoDesktop", {
    platform: options.platform,
    slime: {
      get: async () => ({ visible: shell.visible, bounds: null }),
      toggle: async () => {
        shell.toggles += 1;
        shell.visible = !shell.visible;
        return { visible: shell.visible, bounds: null };
      },
      setQuickViewOpen: async (open: boolean) => {
        shell.asked.push(open);
        return true;
      },
      drawerHeight: async (height: number) => {
        shell.heights.push(height);
        return true;
      },
      dragBegin: async () => {
        shell.drags.push("begin");
        return true;
      },
      dragMove: async () => {
        shell.drags.push("move");
        return true;
      },
      dragEnd: async () => {
        shell.drags.push("end");
        return true;
      },
      setIgnoreMouseEvents: async (ignore: boolean) => {
        shell.ignoreCalls.push(ignore);
        if (ignore && options.failIgnoreTrueOnce === true && !shell.failedIgnore) {
          shell.failedIgnore = true;
          throw new Error("the bridge failed once");
        }
        return true;
      },
      menuClips: options.menuClips === true,
      contextMenu: async (template: DesktopSlimeContextMenuTemplate) => {
        shell.templates.push(template);
        return true;
      },
      voice: async () => options.voiceWindow === true,
      onTalk: (handler: (payload: unknown) => void) => {
        shell.talkHandlers.add(handler);
        return () => {
          shell.talkHandlers.delete(handler);
        };
      },
      talkShortcut: "Option+Space",
    },
    events: {
      on: (event: string, handler: (payload: unknown) => void) => {
        if (event === "slime-visibility") {
          shell.visibilityHandlers.add(handler);
        }
        if (event === "slime-command") {
          shell.commandHandlers.add(handler);
        }
        return () => {
          shell.visibilityHandlers.delete(handler);
          shell.commandHandlers.delete(handler);
        };
      },
    },
  });
  return shell;
}

/** Sends a pointer event of the stage, at the place the test names. */
function pointer(
  type: string,
  target: Element | Document,
  x: number,
  y: number,
  init: PointerEventInit = {},
): void {
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        isPrimary: true,
        button: 0,
        clientX: x,
        clientY: y,
        ...init,
      }),
    );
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
    stubShell();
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
    stubShell();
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
    const input = boxOf('[data-testid="slime-quick-view-composer-input"]');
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
    stubShell();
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
    const lists = host.querySelector('[data-testid="slime-quick-view-scroll"]');
    expect(lists).not.toBeNull();
    expect(lists!.scrollHeight).toBeGreaterThan(lists!.clientHeight);
    const panel = boxOf('[data-testid="slime-quick-view"]');
    const input = boxOf('[data-testid="slime-quick-view-composer-input"]');
    expect(input.bottom).toBeLessThanOrEqual(panel.bottom);
    expect(panel.bottom).toBeLessThanOrEqual(host.getBoundingClientRect().bottom);
  });

  it("keeps the band of identity pinned while the lists scroll under it", async () => {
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
    stubShell();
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

    const scroll = host.querySelector('[data-testid="slime-quick-view-scroll"]') as HTMLElement;
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    const firstRowBefore = boxOf('[data-testid="slime-quick-view-title-waiting"]').top;
    act(() => {
      scroll.scrollTop = 60;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    // The band of identity is handed to the scroll as its own first child, so the sticky index
    // takes it alone: pinned at the top of the scroll box whatever the scroll, while the first
    // row has moved up under it.
    const box = scroll.getBoundingClientRect();
    const chip = boxOf('[data-testid="slime-quick-view-language"]');
    expect(Math.abs(chip.top - box.top)).toBeLessThanOrEqual(1);
    expect(boxOf('[data-testid="slime-quick-view-title-waiting"]').top).toBeLessThan(
      firstRowBefore,
    );
  });
});

describe("the quick view of the surface and the size of its window", () => {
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

  it("draws the figure alone in its square of 128 at the bottom: no line of status while a host is connected", async () => {
    stubShell();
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
    // The figure alone stands at rest: its face, its dots and its badge say the mood, the
    // sessions and what waits. Nothing else is painted around it.
    expect(host.querySelector('[data-testid="slime-status-line"]')).toBeNull();
  });

  it("on the surface the bubble folds at 150 and stands a gap over the head of the figure, never on it", async () => {
    stubShell();
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));

    const bubble = await bubbleBox();
    const figure = box('[data-testid="slime-figure"]');
    expect(bubble.width).toBeLessThanOrEqual(SLIME_SURFACE_SPEECH_MAX_WIDTH);
    // Nothing stands between: the bubble sits a gap above the square of the figure.
    expect(Math.round(figure.top - bubble.bottom)).toBe(SLIME_SURFACE_GAP);
    // The tail of the bubble points at the head of the figure: it is centred on the square.
    const centre = (bubble.left + bubble.right) / 2;
    expect(centre).toBeGreaterThanOrEqual(figure.left);
    expect(centre).toBeLessThanOrEqual(figure.right);
    // Nothing over the figure, nothing out of the window.
    expect(bubble.bottom).toBeLessThanOrEqual(figure.top + 1);
    expect(bubble.left).toBeGreaterThanOrEqual(0);
    expect(bubble.right).toBeLessThanOrEqual(WINDOW_WIDTH);
  });

  it("without a host the bubble stands above the line of status, never over it nor the figure", async () => {
    stubShell();
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    syncTestHosts([]);
    mountNode(surfaceWithoutHost());

    const bubble = await bubbleBox();
    const figure = box('[data-testid="slime-figure"]');
    const status = box('[data-testid="slime-status-line"]');
    expect(bubble.width).toBeLessThanOrEqual(SLIME_SURFACE_SPEECH_MAX_WIDTH);
    // Above the line of status, whose band the closed window reserves.
    expect(bubble.bottom).toBeLessThanOrEqual(status.top + 1);
    expect(status.bottom).toBeLessThanOrEqual(figure.top + 1);
    expect(bubble.left).toBeGreaterThanOrEqual(0);
    expect(bubble.right).toBeLessThanOrEqual(WINDOW_WIDTH);
  });

  it("under a window too short for the stack, the bubble gives its room to the line of status", async () => {
    // A window cut to 228: the room above the figure (92) cannot hold the bubble and the line of
    // status (94), so the stack inverts and the bubble stands right over the figure, under the line.
    stubShell();
    sizeHostLikeWindow(WINDOW_WIDTH, 228);
    syncTestHosts([]);
    mountNode(surfaceWithoutHost());

    const bubble = await bubbleBox();
    const figure = box('[data-testid="slime-figure"]');
    const status = box('[data-testid="slime-status-line"]');
    expect(bubble.bottom).toBeLessThanOrEqual(figure.top + 1);
    expect(bubble.top).toBeGreaterThanOrEqual(0);
    // The line of status keeps its place over the bubble.
    expect(status.bottom).toBeLessThanOrEqual(bubble.top + 1);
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
    stubShell();
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));

    const bubble = await bubbleBox();
    expect(bubble.width).toBeLessThanOrEqual(SLIME_SURFACE_SPEECH_MAX_WIDTH);
    expect(bubble.left).toBeGreaterThanOrEqual(0);
    expect(bubble.right).toBeLessThanOrEqual(WINDOW_WIDTH);
  });
});

describe("the surface of a shell without the companion bridge", () => {
  /** The box of an element of the host, or a failure naming what was not drawn. */
  function box(selector: string): DOMRect {
    const element = host.querySelector(selector);
    if (!element) throw new Error(`nothing drawn for ${selector}`);
    return element.getBoundingClientRect();
  }

  it("keeps the surface it had before the companion: its body drags, its figure at 56, no stage", async () => {
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    // No shell stubbed: the bridge is absent, like an older desktop.
    mountNode(surfaceNode(counter));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    // No stage of the companion: the widget of before, with no line of status.
    expect(host.querySelector('[data-testid="slime-surface-stage"]')).toBeNull();
    expect(host.querySelector('[data-testid="slime-widget"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="slime-status-line"]')).toBeNull();

    const figure = box('[data-testid="slime-avatar"]');
    expect(figure.width).toBe(56);
    // The body drags the window, in CSS, as it always did: the drag region is on the square.
    const dragHost = host.querySelector('[data-testid="slime-widget"] [style*="app-region"]');
    expect(dragHost).not.toBeNull();
    expect(getComputedStyle(dragHost!).getPropertyValue("-webkit-app-region")).toBe("drag");

    // And the pointer listeners are off: a press and a move start nothing.
    const avatar = host.querySelector('[data-testid="slime-avatar"]')!;
    pointer("pointerdown", avatar, figure.left + 10, figure.top + 10);
    pointer("pointermove", avatar, figure.left + 60, figure.top + 10);
    pointer("pointerup", avatar, figure.left + 60, figure.top + 10);
    // Nothing to listen to: no assertion on a bridge, the layout itself is the proof.
    expect(host.querySelector('[data-testid="slime-surface-stage"]')).toBeNull();
  });
});

describe("the line of status without a host", () => {
  it("says it waits for a host while none is connected, a dot and a word above the figure", async () => {
    stubShell();
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    syncTestHosts([]);
    mountNode(surfaceWithoutHost());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    const line = host.querySelector('[data-testid="slime-status-line"]');
    if (!line) throw new Error("nothing drawn for the line of status");
    expect((line.textContent ?? "").trim()).toBe("Waiting for a host");
    // A dot and a word, the band the desktop reserves, over the figure.
    expect(line.childElementCount).toBe(2);
    const status = line.getBoundingClientRect();
    expect(Math.round(status.width)).toBe(220);
    expect(Math.round(status.height)).toBe(32);
    const figure = host.querySelector('[data-testid="slime-figure"]')!.getBoundingClientRect();
    expect(status.bottom).toBeLessThanOrEqual(figure.top + 1);
  });
});

describe("the Hide of the menu", () => {
  it("sets the Slime hidden, and never flips one that already is", async () => {
    const shell = stubShell();
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    for (const handler of shell.commandHandlers) {
      handler({ command: "hide" });
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(shell.toggles).toBe(1);

    // Hidden already: the Hide entry asks nothing.
    shell.visible = false;
    for (const handler of shell.commandHandlers) {
      handler({ command: "hide" });
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(shell.toggles).toBe(1);
  });
});

describe("the clicks that pass through the empty parts", () => {
  async function mountedSurface(shell: Shell): Promise<void> {
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));
    void shell;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
  }

  function figureBox(): DOMRect {
    const element = host.querySelector('[data-testid="slime-figure"]');
    if (!element) throw new Error("nothing drawn for the figure");
    return element.getBoundingClientRect();
  }

  async function clickFigure(): Promise<void> {
    const box = figureBox();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    pointer("pointerdown", host.querySelector('[data-testid="slime-figure"]')!, x, y);
    pointer("pointerup", host.querySelector('[data-testid="slime-figure"]')!, x, y);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
  }

  it("computes the capture again when the drawer closes, from the last place of the pointer", async () => {
    const shell = stubShell();
    await mountedSurface(shell);
    const box = figureBox();

    // The pointer rests on an empty part: the clicks pass through.
    pointer("pointermove", document, box.left - 150, box.top);
    expect(shell.ignoreCalls).toEqual([true]);

    // A click opens the drawer: the drawer takes every click. (The mount itself asked for the
    // closed state first, as the widget asks the bridge at each change.)
    await clickFigure();
    expect(shell.asked).toEqual([false, true]);
    expect(shell.ignoreCalls).toEqual([true, false]);

    // The pointer stands over the drawer while it is open: nothing changes.
    pointer("pointermove", document, box.left - 150, box.top);
    expect(shell.ignoreCalls).toEqual([true, false]);

    // The drawer closes: the capture is computed again from the last place of the pointer,
    // which is now an empty part, and the clicks pass through again.
    await clickFigure();
    expect(shell.asked).toEqual([false, true, false]);
    expect(shell.ignoreCalls).toEqual([true, false, true]);
  });

  it("asks again after a failed call: a leave computes the capture as a move does", async () => {
    const shell = stubShell({ failIgnoreTrueOnce: true });
    await mountedSurface(shell);
    const box = figureBox();

    // The first pass-through fails: the flag comes back, so the next compute asks again.
    pointer("pointermove", document, box.left - 150, box.top);
    expect(shell.ignoreCalls).toEqual([true]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    // No new move: the leave of the document computes the capture, and the call succeeds.
    await act(async () => {
      document.dispatchEvent(new PointerEvent("pointerleave"));
    });
    expect(shell.ignoreCalls).toEqual([true, true]);
  });

  it("computes the capture again when the window is shown or hidden", async () => {
    const shell = stubShell({ failIgnoreTrueOnce: true });
    await mountedSurface(shell);
    const box = figureBox();

    pointer("pointermove", document, box.left - 150, box.top);
    expect(shell.ignoreCalls).toEqual([true]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    // The window hides: the capture is computed again (the call failed once, so the compute
    // asks again). The show computes it again too, and asks nothing that already holds.
    await act(async () => {
      for (const handler of shell.visibilityHandlers) {
        handler({ visible: false });
      }
    });
    expect(shell.ignoreCalls).toEqual([true, true]);
    await act(async () => {
      for (const handler of shell.visibilityHandlers) {
        handler({ visible: true });
      }
    });
    expect(shell.ignoreCalls).toEqual([true, true]);
  });

  it("on Linux the pass-through is never asked at all", async () => {
    const shell = stubShell({ platform: "linux" });
    await mountedSurface(shell);
    const box = figureBox();

    pointer("pointermove", document, box.left - 150, box.top);
    expect(shell.ignoreCalls).toEqual([]);
  });
});

describe("the hand on the figure", () => {
  function figureElement(): HTMLElement {
    const element = host.querySelector('[data-testid="slime-figure"]');
    if (!element) throw new Error("nothing drawn for the figure");
    return element as HTMLElement;
  }

  it("a pointercancel ends a drag, and a second pointer is ignored from its press", async () => {
    const shell = stubShell();
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    const figure = figureElement();
    const box = figure.getBoundingClientRect();
    const x = box.left + 20;
    const y = box.top + 20;

    // The primary pointer starts a drag once it passes the threshold.
    pointer("pointerdown", figure, x, y);
    pointer("pointermove", figure, x + 20, y);
    expect(shell.drags).toEqual(["begin", "move"]);

    // The system takes the pointer back: the drag ends like a leave.
    act(() => {
      figure.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerId: 1 }));
    });
    expect(shell.drags).toEqual(["begin", "move", "end"]);

    // A pointer that is not the primary one never starts anything.
    pointer("pointerdown", figure, x, y, { isPrimary: false, pointerId: 2 });
    pointer("pointermove", figure, x + 60, y, { isPrimary: false, pointerId: 2 });
    pointer("pointerup", figure, x + 60, y, { isPrimary: false, pointerId: 2 });
    expect(shell.drags).toEqual(["begin", "move", "end"]);
  });

  it("a focus no key and no press brought is given back; a Tab or a press keeps it on the figure", async () => {
    stubShell();
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    const button = figureElement().querySelector('[role="button"]');
    if (!(button instanceof HTMLElement)) throw new Error("the figure draws no button to focus");

    // A window shown again takes the focus, and hands it to the first control of its page, though
    // no key was pressed: the figure gives that focus back, so no ring of the keyboard stands
    // around it.
    act(() => {
      button.focus();
    });
    expect(document.activeElement).toBe(document.body);

    // A Tab keeps the focus it brings.
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      button.focus();
    });
    expect(document.activeElement).toBe(button);
    act(() => {
      button.blur();
    });
    expect(document.activeElement).toBe(document.body);

    // So does a press of the pointer on the figure.
    pointer("pointerdown", figureElement(), 0, 0);
    act(() => {
      button.focus();
    });
    expect(document.activeElement).toBe(button);
  });
});

/** A right click of the figure: the native menu is asked with the template of the stage. */
function rightClickFigure(): void {
  const figure = host.querySelector('[data-testid="slime-figure"]');
  if (!figure) throw new Error("nothing drawn for the figure");
  act(() => {
    figure.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
}

/** The template the stage sent last, or a failure naming how many it sent. */
function lastTemplate(shell: Shell): DesktopSlimeContextMenuTemplate {
  if (shell.templates.length === 0) throw new Error("the stage sent no template");
  return shell.templates[shell.templates.length - 1]!;
}

describe("the menu of the avatars on the surface", () => {
  /** Headless Chromium reports a motion the owner never asked for: the figure of the surface
   * reads the real media query, so the test answers it like a desktop, as the browser setup
   * answers the queries of the pointer. */
  let restoreMotion: (() => void) | null = null;

  beforeEach(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = ((query: string): MediaQueryList => {
      const list = real(query);
      if (query !== "(prefers-reduced-motion: reduce)") {
        return list;
      }
      return new Proxy(list, {
        get(target, property) {
          if (property === "matches") return false;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }) as typeof window.matchMedia;
    restoreMotion = () => {
      window.matchMedia = real;
    };
  });

  afterEach(() => {
    restoreMotion?.();
    restoreMotion = null;
  });

  async function mounted(shell: Shell): Promise<void> {
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    void shell;
  }

  it("with the flag of the shell, the two submenus stand between the languages and the sync", async () => {
    const shell = stubShell({ menuClips: true });
    await mounted(shell);
    rightClickFigure();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const template = lastTemplate(shell);
    expect(template.entries.map((entry) => entry.command)).toEqual([
      "talk",
      "open-window",
      "language",
      "chibi",
      "animation",
      "sync-sessions",
      "hide",
    ]);
    const chibi = template.entries.find(
      (entry): entry is Extract<typeof entry, { command: "chibi" }> => entry.command === "chibi",
    );
    if (!chibi) throw new Error("no Chibi submenu in the template");
    // One entry per avatar of the registry, in its order, marked on the one worn.
    expect(chibi.avatars.map((avatar) => avatar.id)).toEqual([...AVATAR_IDS]);
    expect(chibi.avatars.filter((avatar) => avatar.checked).map((avatar) => avatar.id)).toEqual([
      "slime",
    ]);
    const animation = template.entries.find(
      (entry): entry is Extract<typeof entry, { command: "animation" }> =>
        entry.command === "animation",
    );
    if (!animation) throw new Error("no Animation submenu in the template");
    // The clips of the avatar worn: the ten gestures of the Slime.
    expect(animation.clips.map((clip) => clip.id)).toEqual(
      avatarClipsOf("slime").map((clip) => clip.clip),
    );
    expect(animation.clips.every((clip) => clip.label.length > 0)).toBe(true);
    expect(chibi.avatars.every((avatar) => avatar.label.length > 0)).toBe(true);
  });

  it("without the flag, the template has no submenu more than the menu of before", async () => {
    const shell = stubShell();
    await mounted(shell);
    rightClickFigure();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const template = lastTemplate(shell);
    expect(template.entries.map((entry) => entry.command)).toEqual([
      "talk",
      "open-window",
      "language",
      "sync-sessions",
      "hide",
    ]);
  });

  it("under Reduce Motion the template offers no clips, and keeps the Chibi submenu", async () => {
    // The figure ignores every gesture under Reduce Motion, so the clips would be entries that
    // answer nothing: the Animation submenu goes out. A choice of chibi changes the setting and
    // plays nothing, so the Chibi submenu keeps its place.
    const real = window.matchMedia.bind(window);
    window.matchMedia = ((query: string): MediaQueryList => {
      const list = real(query);
      if (query !== "(prefers-reduced-motion: reduce)") {
        return list;
      }
      return new Proxy(list, {
        get(target, property) {
          if (property === "matches") return true;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }) as typeof window.matchMedia;
    try {
      const shell = stubShell({ menuClips: true });
      await mounted(shell);
      rightClickFigure();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      const template = lastTemplate(shell);
      expect(template.entries.map((entry) => entry.command)).toEqual([
        "talk",
        "open-window",
        "language",
        "chibi",
        "sync-sessions",
        "hide",
      ]);
      const chibi = template.entries.find(
        (entry): entry is Extract<typeof entry, { command: "chibi" }> => entry.command === "chibi",
      );
      if (!chibi) throw new Error("no Chibi submenu in the template");
      // Every avatar of the registry, the one worn marked, and no Animation submenu after it.
      expect(chibi.avatars.map((avatar) => avatar.id)).toEqual([...AVATAR_IDS]);
      expect(chibi.avatars.filter((avatar) => avatar.checked).map((avatar) => avatar.id)).toEqual([
        "slime",
      ]);
      expect(
        template.entries.some(
          (entry): entry is Extract<typeof entry, { command: "animation" }> =>
            entry.command === "animation",
        ),
      ).toBe(false);
    } finally {
      window.matchMedia = real;
    }
  });

  it("a command chibi saves the avatar in the settings, an unknown name reads as the Slime", async () => {
    const shell = stubShell({ menuClips: true });
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeAvatar: "slime" }));
    await mounted(shell);
    for (const handler of shell.commandHandlers) {
      handler({ command: "chibi", avatar: "cat" });
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    const stored = JSON.parse((await AsyncStorage.getItem(APP_SETTINGS_KEY)) ?? "{}") as {
      slimeAvatar?: string;
    };
    expect(stored.slimeAvatar).toBe("cat");

    // The name the registry does not know falls back to the Slime itself.
    for (const handler of shell.commandHandlers) {
      handler({ command: "chibi", avatar: "dragon" });
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    const again = JSON.parse((await AsyncStorage.getItem(APP_SETTINGS_KEY)) ?? "{}") as {
      slimeAvatar?: string;
    };
    expect(again.slimeAvatar).toBe("slime");
  });

  it("a command animation plays the clip once on the figure, and the figure comes back to its mood", async () => {
    const shell = stubShell({ menuClips: true });
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeAvatar: "sprout" }));
    await mounted(shell);
    // The frame of the sheet a pack shows, named by the figure itself.
    const frame = (): string =>
      host.querySelector("[data-chibi-frame]")?.getAttribute("data-chibi-frame") ?? "";
    // The settings read first: the pack alone carries a frame of sheet.
    await act(async () => {
      for (let spins = 0; spins < 100 && frame() === ""; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(frame().startsWith("idle:")).toBe(true);

    // The clip asked plays once: the hurt sheet runs instead of the sheet of the mood.
    act(() => {
      for (const handler of shell.commandHandlers) {
        handler({ command: "animation", clip: "hurt" });
      }
    });
    // The clip takes the place of the sheet of the mood at once, from its first frame.
    expect(frame().startsWith("hurt:")).toBe(true);

    // The hurt sheet runs once (eight frames at 16 fps), then the sheet of the mood comes back.
    // The clock of the test page runs slow, so the poll waits several laps of it, but the wait
    // stays bounded at about two seconds: inside a longer poll a second run of the sheet would
    // end the poll the same way and the once would prove nothing.
    await act(async () => {
      for (let spins = 0; spins < 100 && !frame().startsWith("idle:"); spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(frame().startsWith("idle:")).toBe(true);

    // The clip played once: no hurt again in the second that follows. A lone gesture of the life
    // cannot reach the figure that soon (its first one waits at least fourteen seconds), so a
    // hurt here would be the sheet of the clip asked again.
    await act(async () => {
      for (let spins = 0; spins < 50; spins += 1) {
        expect(frame().startsWith("hurt:")).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
  });

  it("when the clip is over the life answers a change of mood again", async () => {
    const shell = stubShell({ menuClips: true });
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeAvatar: "sprout" }));
    await mounted(shell);
    const frame = (): string =>
      host.querySelector("[data-chibi-frame]")?.getAttribute("data-chibi-frame") ?? "";
    await act(async () => {
      for (let spins = 0; spins < 100 && frame() === ""; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(frame().startsWith("idle:")).toBe(true);

    // The clip asked plays, then the sheet of rest comes back and the stage takes the animation
    // back, so what the life asks reaches the figure again.
    act(() => {
      for (const handler of shell.commandHandlers) {
        handler({ command: "animation", clip: "hurt" });
      }
    });
    expect(frame().startsWith("hurt:")).toBe(true);
    await act(async () => {
      for (let spins = 0; spins < 100 && !frame().startsWith("idle:"); spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(frame().startsWith("idle:")).toBe(true);

    // The mood changes to one that waits for its owner: the sheet of the mood stays the sheet of
    // rest, but the life answers the change with the hop of its reaction, and the walk sheet runs
    // once. With the clip of the menu left in the stage the reaction never reaches the figure and
    // the frame stays on the sheet of rest.
    act(() => {
      useSessionStore.setState({
        sessions: {
          [SERVER_ID]: {
            serverId: SERVER_ID,
            client: null,
            hasHydratedAgents: true,
            agents: new Map([
              [
                "agent-approval",
                {
                  id: "agent-approval",
                  status: "running",
                  title: "One waiting",
                  lastActivityAt: new Date(),
                  pendingPermissions: ["permission-1"],
                  archived: false,
                },
              ],
            ]),
            agentDetails: new Map(),
          },
        } as never,
      });
    });
    await act(async () => {
      for (let spins = 0; spins < 100 && !frame().startsWith("walk:"); spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(frame().startsWith("walk:")).toBe(true);
  });

  it("a clip the avatar worn cannot play is ignored", async () => {
    const shell = stubShell({ menuClips: true });
    await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ slimeAvatar: "sprout" }));
    await mounted(shell);
    const frame = (): string =>
      host.querySelector("[data-chibi-frame]")?.getAttribute("data-chibi-frame") ?? "";
    await act(async () => {
      for (let spins = 0; spins < 100 && frame() === ""; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(frame().startsWith("idle:")).toBe(true);

    // The hurt sheet the sprout can play runs, and the clip of the menu holds its place.
    act(() => {
      for (const handler of shell.commandHandlers) {
        handler({ command: "animation", clip: "hurt" });
      }
    });
    expect(frame().startsWith("hurt:")).toBe(true);

    // Startle is a gesture of the drawn avatars alone: the stage refuses it for the sprout, and
    // the hurt sheet keeps running. Without the guard the clip would be replaced at once and the
    // sheet of rest would come back.
    act(() => {
      for (const handler of shell.commandHandlers) {
        handler({ command: "animation", clip: "startle" });
      }
    });
    expect(frame().startsWith("hurt:")).toBe(true);
  });
});

/** A host client whose raw dictation messages a test emits by hand. */
function fakeDictationClient() {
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

describe("the spoken shortcuts of the surface", () => {
  it("the surface hears a spoken order and runs it, like a main window does", async () => {
    await AsyncStorage.setItem(
      APP_SETTINGS_KEY,
      JSON.stringify({ slimeSpokenShortcuts: true, slimeVisible: false }),
    );
    // The shell never names the companion the speaker: the voice of the desktop is picked
    // among the main windows only. The surface runs its shortcuts all the same.
    stubShell({ voiceWindow: false });
    const client = fakeDictationClient();
    sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
    const counter = { reads: 0 };
    mountNode(surfaceNode(counter));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    // The client of the session store is seeded after the mount: the seeding of the host
    // runtime, on the mount, would replace a client set before it.
    useSessionStore.setState({
      sessions: {
        [SERVER_ID]: {
          serverId: SERVER_ID,
          client,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
        },
      } as never,
    });

    // The phrase is decided while it is still spoken, and the surface runs it: the Slime the
    // surface draws asks the setting, and the storage keeps it.
    client.emitDictationPartial("d1", "Montre le slime");
    let stored: { slimeVisible?: boolean } = {};
    await act(async () => {
      for (let spins = 0; spins < 200; spins += 1) {
        stored = JSON.parse((await AsyncStorage.getItem(APP_SETTINGS_KEY)) ?? "{}") as {
          slimeVisible?: boolean;
        };
        if (stored.slimeVisible === true) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(stored.slimeVisible).toBe(true);
  });
});

describe("the talk of the machine", () => {
  /**
   * A talk of the test: the real controller over a fake dictation, whose starts the test reads.
   * Nothing of the dictation of the app is touched.
   */
  function fakeTalk() {
    const starts: Array<{ targetKey: string }> = [];
    let confirms = 0;
    let partial: ((text: string, dictationId: string) => void) | null = null;
    const controller = new TalkController({
      startDictation: async (target) => {
        starts.push({ targetKey: target.key });
        return null;
      },
      confirmDictation: async () => {
        confirms += 1;
      },
      cancelDictation: async () => {},
      subscribePartials: (listener) => {
        partial = listener;
        return () => {};
      },
      subscribeVolume: () => () => {},
      send: () => {},
      stopReading: () => {},
      onState: () => {},
      now: Date.now,
      setTimer: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs);
        return {
          cancel: () => {
            clearTimeout(timer);
          },
        };
      },
      clearTimer: (timer) => {
        timer.cancel();
      },
    });
    return {
      controller,
      starts,
      confirms: () => confirms,
      partial: (text: string) => partial!(text, "d1"),
    };
  }

  it("the shortcut of the shell toggles a talk of the press mode, and a press ends one", async () => {
    const shell = stubShell();
    const talk = fakeTalk();
    setSlimeTalkForTests(talk.controller);
    try {
      sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
      const counter = { reads: 0 };
      mountNode(surfaceNode(counter));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });

      // The combination fires wherever the owner works: a talk of the press mode begins, on the
      // target of the talk alone. The start runs through the controller's queue: a tick lets it.
      for (const handler of shell.talkHandlers) {
        handler({});
      }
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(talk.starts).toEqual([{ targetKey: SLIME_TALK_TARGET }]);
      expect(talk.controller.getState()).toBe("listening");

      // The toggle began a talk of the press mode: a word and the silence after it end the talk
      // alone, with no release. A hold would never confirm by itself.
      talk.partial("an order spoken to the figure");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, TALK_SILENCE_MS + 120));
      });
      expect(talk.confirms()).toBe(1);

      // A press while the talk confirms cancels it, and a second talk never begins from it.
      for (const handler of shell.talkHandlers) {
        handler({});
      }
      expect(talk.controller.getState()).toBe("idle");
      expect(talk.starts).toHaveLength(1);
    } finally {
      setSlimeTalkForTests(null);
    }
  });

  it("with no host connected, the talk of the machine does nothing", async () => {
    const shell = stubShell();
    const talk = fakeTalk();
    setSlimeTalkForTests(talk.controller);
    try {
      sizeHostLikeWindow(WINDOW_WIDTH, WINDOW_HEIGHT);
      const counter = { reads: 0 };
      mountNode(surfaceNode(counter));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      // The host is gone: no session to talk on, and the stage knows it.
      syncTestHosts([]);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      for (const handler of shell.talkHandlers) {
        handler({});
      }
      expect(talk.starts).toEqual([]);
      expect(talk.controller.getState()).toBe("idle");
    } finally {
      setSlimeTalkForTests(null);
    }
  });
});
