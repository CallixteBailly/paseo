import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { router } from "expo-router";
import { createRegistriesRoot } from "@/core-actions/testing";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { queryClient as appQueryClient } from "@/data/query-client";
import type { DictationStore, DictationStoreState, StartDictationInput } from "@/dictation";
import { defaultHostAppearance } from "@/hosts/appearance";
import { useDraftStore } from "@/stores/draft-store";
import { NEW_WORKSPACE_DRAFT_KEY } from "@/stores/draft-keys";
import {
  getHostRuntimeStore,
  type HostRuntimeController,
  type HostRuntimeSnapshot,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { HostProfile } from "@/types/host-connection";
import { buildHostAgentDetailRoute, buildHostWorkspaceRoute } from "@/utils/host-routes";
import { resetSlimeAssistantAgent, slimeAssistantAgentStore } from "./assistant/agent-store";
import { slimeAssistantFollowStore } from "./assistant/slime-assistant-follow";
import { sendTalkOrder } from "./assistant/talk-order";
import { SLIME_TALK_TARGET, TalkController, TALK_SILENCE_MS } from "./assistant/talk-controller";
import {
  ProjectPickerButton,
  SLIME_COMPOSER_DRAFT_KEY,
  SlimeQuickView,
  TALK_CLICK_WINDOW_MS,
  TALK_TAP_MAX_MS,
} from "./SlimeQuickView";
import type { SlimeAgentInput } from "./derive-slime-state";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const noop = () => {};

/** Counts the closes the quick view asked for; a test resets it before it renders. */
const closesAsked = { count: 0 };
function countClose(): void {
  closesAsked.count += 1;
}

// A routine that waits for its owner: the quick view lists it with the word that opens its page.
const routine = {
  scheduleId: "sch_daily_check",
  title: "Daily check",
  outcome: "waiting",
  nextRunAt: null,
} as const;

// A running agent of one server, with the workspace the session store knows it by.
const runningAgent: SlimeAgentInput & { serverId: string } = {
  id: "a-working",
  status: "running",
  title: "Agent on the loose",
  lastActivityAt: new Date("2026-12-28T10:00:00.000Z").toISOString(),
  pendingPermissions: 0,
  archived: false,
  serverId: "srv",
};

function seedAgentWithWorkspace(workspaceId: string): void {
  const sessions = {
    srv: {
      serverId: "srv",
      client: null,
      hasHydratedAgents: true,
      agents: new Map([["a-working", { ...runningAgent, workspaceId }]]),
      agentDetails: new Map(),
    },
  };
  useSessionStore.setState({ sessions: sessions as never });
}

/** The desktop shell a test answers with: the routes a main window was asked to open. */
function stubNavigateMainWindow(answer: (route: string) => Promise<boolean> = async () => true): {
  routes: string[];
  fail: () => void;
} {
  const routes: string[] = [];
  let refuse = false;
  vi.stubGlobal("paseoDesktop", {
    slime: {
      navigateMainWindow: async (route: string) => {
        routes.push(route);
        if (refuse) throw new Error("the bridge is gone");
        return await answer(route);
      },
    },
  });
  return {
    routes,
    fail: () => {
      refuse = true;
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

/** Seeds one host whose project overview reads count themselves, with or without the feature. */
function seedProjectHost(counter: { reads: number }, carriesProjects: boolean): void {
  syncTestHosts(["srv"]);
  setHostRuntimeState("srv", {
    connectionStatus: "online",
    client: (() => {
      const client = new DaemonClient({
        url: "ws://127.0.0.1:1/slime-quick-view-browser-test",
        clientId: "slime-quick-view-browser-test",
        reconnect: { enabled: false },
      });
      Object.assign(client, {
        getProjectOverview: async () => {
          counter.reads += 1;
          return { error: null, projects: [] };
        },
      });
      return client;
    })(),
  });
  const sessions = {
    srv: {
      serverId: "srv",
      client: null,
      hasHydratedAgents: true,
      agents: new Map(),
      agentDetails: new Map(),
      serverInfo: { features: { projectManagement: carriesProjects } },
    },
  };
  useSessionStore.setState({ sessions: sessions as never });
}

/** What the brain of the Slime answers on the wire, as a readiness names it. */
function ensureAnswer(readiness: "ready" | "key-missing") {
  return {
    requestId: "ensure-1",
    agentId: "a-slime",
    workspaceId: "ws-slime",
    created: false,
    providerId: "zai",
    model: "glm-5.4",
    approvals: "full" as const,
    readiness,
    error: null,
  };
}

/** A host client whose brain a test answers by hand: its asks, its sends, its raw messages. */
function fakeBrainClient(readiness: "ready" | "key-missing" = "ready") {
  const asks: Array<{ providerId?: string; model?: string; approvals?: string }> = [];
  const sends: Array<{ agentId: string; text: string }> = [];
  const answers: Array<{ agentId: string; requestId: string; response: unknown }> = [];
  const listeners = new Set<(message: never) => void>();
  const follows: string[] = [];
  let timelineHandler: ((message: never) => void) | null = null;
  const sendState = { refuse: false };
  const client = {
    subscribeRawMessages(listener: (message: never) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    // The follow of the stream of the agent of the Slime asks for its timeline here.
    subscribeAgentTimeline(agentId: string, handler: (message: never) => void) {
      follows.push(agentId);
      timelineHandler = handler;
      return () => {
        timelineHandler = null;
      };
    },
    respondToPermissionAndWait: async (agentId: string, requestId: string, response: unknown) => {
      answers.push({ agentId, requestId, response });
      return {};
    },
    // The runtime of the host reads the last handshake of its client; the fake holds none.
    getLastServerInfoMessage: () => null,
    slimeAgentEnsure: async (input: {
      providerId?: string;
      model?: string;
      approvals?: string;
    }) => {
      asks.push(input);
      return ensureAnswer(readiness);
    },
    sendAgentMessage: async (agentId: string, text: string) => {
      if (sendState.refuse) throw new Error("the host refused the send");
      sends.push({ agentId, text });
      return {};
    },
    emit(message: unknown): void {
      for (const listener of listeners) {
        listener(message as never);
      }
    },
  };
  return {
    client,
    asks,
    sends,
    answers,
    follows,
    handlerOf: () => timelineHandler,
    refuseSends: () => {
      sendState.refuse = true;
    },
  };
}

/** Seeds one host whose session holds the brain client and the features its daemon carries. */
function seedBrainHost(
  brain: ReturnType<typeof fakeBrainClient>,
  features: Record<string, boolean>,
): void {
  syncTestHosts(["srv"]);
  setHostRuntimeState("srv", {
    connectionStatus: "online",
    client: brain.client as unknown as DaemonClient,
  });
  useSessionStore.setState({
    sessions: {
      srv: {
        serverId: "srv",
        client: brain.client,
        hasHydratedAgents: true,
        agents: new Map(),
        agentDetails: new Map(),
        serverInfo: { features },
      },
    } as never,
  });
}

/** Makes the window know the agent of the Slime, as a background ask would have written it. */
function knowSlimeAgent(
  agentId = "a-slime",
  workspaceId: string | null = "ws-slime",
  serverId = "srv",
  readiness: "ready" | "key-missing" = "ready",
): void {
  act(() => {
    slimeAssistantAgentStore.setState({
      agent: {
        agentId,
        serverId,
        workspaceId,
        providerId: "zai",
        model: "glm-5.4",
        approvals: "full",
        readiness,
      },
    });
  });
}

/**
 * The routes the quick view hands to the router of its own window. The global router of
 * expo-router is a plain object, so the test swaps its two imperative calls by hand and puts
 * them back when the test is done.
 */
function captureRouterCalls(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const push = router.push;
  const navigate = router.navigate;
  const record = (href: unknown): void => {
    calls.push(String(href));
  };
  router.push = record as typeof router.push;
  router.navigate = record as typeof router.navigate;
  return {
    calls,
    restore: () => {
      router.push = push;
      router.navigate = navigate;
    },
  };
}

/** Types an order into the field of the composer, without sending it. */
async function typeOrder(text: string): Promise<void> {
  const input = host.querySelector<HTMLTextAreaElement>(
    '[data-testid="slime-quick-view-composer-input"]',
  );
  if (!input) throw new Error("the composer of the quick view has no field");
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!setter) throw new Error("expected the native value setter");
  await act(async () => {
    setter.call(input, text);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
  });
}

/** Types an order into the composer of the quick view and sends it with Enter, as typed. */
async function submitOrder(text: string): Promise<void> {
  await typeOrder(text);
  const input = host.querySelector<HTMLTextAreaElement>(
    '[data-testid="slime-quick-view-composer-input"]',
  );
  if (!input) throw new Error("the composer of the quick view has no field");
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
}

/** A typed fake of the dictations of the app: the presses it records, and nothing running. */
function fakeDictationStore(starts: StartDictationInput[]): DictationStore {
  const idle: DictationStoreState = {
    activeCaptureTargetKey: null,
    sessionsByTargetKey: {},
    onScreenTargetKeys: new Set<string>(),
  };
  return {
    getState: () => idle,
    getInitialState: () => idle,
    subscribe: () => () => {},
    start: async (input) => {
      starts.push(input);
      return null;
    },
    confirm: async () => {},
    cancel: async () => {},
    retry: () => {},
    saveRecording: async () => {},
    attachComposer: () => () => {},
    subscribeNotices: () => () => {},
  };
}

/**
 * A talk of the test: the controller over a fake clock and a fake dictation, whose orders stage
 * the way `sendTalkOrder` stages them in the app. The timer of the silence fires by hand.
 */
function fakeTalk() {
  let now = 1_000_000;
  let confirms = 0;
  let cancels = 0;
  const sent: string[] = [];
  const starts: Array<{ targetKey: string }> = [];
  let partial: ((text: string, dictationId: string) => void) | null = null;
  const timers: Array<{ at: number; callback: () => void }> = [];
  const controller = new TalkController({
    startDictation: async (target) => {
      starts.push({ targetKey: target.key });
      return null;
    },
    confirmDictation: async () => {
      confirms += 1;
    },
    cancelDictation: async () => {
      cancels += 1;
    },
    subscribePartials: (listener) => {
      partial = listener;
      return () => {};
    },
    subscribeVolume: () => () => {},
    send: (text) => {
      sent.push(text);
      sendTalkOrder({ serverId: "srv", text });
    },
    stopReading: () => {},
    onState: () => {},
    now: () => now,
    setTimer: (callback, delayMs) => {
      const timer = { at: now + delayMs, callback };
      timers.push(timer);
      return {
        cancel: () => {
          const index = timers.indexOf(timer);
          if (index >= 0) timers.splice(index, 1);
        },
      };
    },
    clearTimer: (timer) => {
      timer.cancel();
    },
  });
  return {
    controller,
    sent,
    starts,
    partial: (text: string) => partial!(text, "d1"),
    confirms: () => confirms,
    cancels: () => cancels,
    advance: (ms: number) => {
      const until = now + ms;
      for (const timer of timers.splice(0)) {
        if (timer.at <= until) {
          now = Math.max(now, timer.at);
          timer.callback();
        } else {
          timers.push(timer);
        }
      }
      now = until;
    },
  };
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  host.style.width = "480px";
  document.body.appendChild(host);
  root = createRegistriesRoot(host);
  appQueryClient.clear();
});

afterEach(() => {
  act(() => root.unmount());
  appQueryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
  useSessionStore.setState({ sessions: {} });
  useDraftStore.setState({ drafts: {} });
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

describe("the quick view of the Slime", () => {
  it("the microphone is a talk button: a tap talks until the silence, and its order is staged", async () => {
    syncTestHosts(["srv"]);
    // The talk of the test: a controller over a fake clock and a fake dictation, whose orders
    // stage the way the app's own do. The real singletons of the app are never driven.
    const talk = fakeTalk();
    const dictation = fakeDictationStore([]);
    render(
      <SlimeQuickView
        agents={[]}
        routines={[]}
        dictation={dictation}
        talk={talk.controller}
        onClose={noop}
      />,
    );

    // A click is a press held a moment: it begins the talk as a hold and, released within the
    // length of a tap, carries it on in the press mode. The target is the talk's own: no
    // composer draft.
    await act(async () => {
      await page.getByTestId("slime-quick-view-dictate").click();
      // The controller confirms and starts through its queue: a tick lets it run.
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.starts).toEqual([{ targetKey: SLIME_TALK_TARGET }]);
    expect(talk.controller.getState()).toBe("listening");

    // A word is heard: 1 200 ms of silence after it end the talk, and not before.
    talk.partial("check the nightly run");
    talk.advance(TALK_SILENCE_MS - 1);
    expect(talk.confirms()).toBe(0);
    talk.advance(1);
    // The confirm runs through the controller's queue: a tick lets it land.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(talk.confirms()).toBe(1);

    // The final transcript goes to the order, never to the draft of the composer. The order is
    // staged the way a typed one is: the New workspace flow reads it at its flush.
    expect(talk.controller.deliverFinal("check the nightly run")).toBe(true);
    expect(talk.sent).toEqual(["check the nightly run"]);
    useDraftStore.getState().flushDraftText(NEW_WORKSPACE_DRAFT_KEY);
    expect(useDraftStore.getState().drafts[NEW_WORKSPACE_DRAFT_KEY]?.input.text).toBe(
      "check the nightly run",
    );
    expect(useDraftStore.getState().drafts[SLIME_COMPOSER_DRAFT_KEY]).toBeUndefined();
    expect(talk.controller.getState()).toBe("idle");
  });

  it("holds no button inside another: a task is one row that says what it opens", () => {
    render(<SlimeQuickView agents={[]} routines={[routine]} onClose={noop} />);

    expect(document.querySelectorAll("button button")).toHaveLength(0);
    const rows = [...host.querySelectorAll('[role="button"]')];
    const row = rows.find((entry) => entry.textContent?.includes("Daily check"));
    expect(row?.textContent).toContain("Report");
    expect(row?.querySelector("button")).toBeNull();
  });

  it("opens the menu of its project picker from the picker itself", async () => {
    render(
      <DropdownMenu>
        <ProjectPickerButton label="No project" />
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={noop}>demo</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    expect(document.querySelectorAll("button button")).toHaveLength(0);
    await act(async () => {
      await page.getByTestId("slime-quick-view-project-picker").click();
    });
    await expect.element(page.getByRole("menuitem", { name: "demo" })).toBeVisible();
  });

  it("the band of identity says who the Slime is, and its chips open and close the drawer", async () => {
    const onClose = vi.fn(() => {});
    render(<SlimeQuickView agents={[]} routines={[]} onClose={onClose} />);

    // The name of the chibi worn, the status of a window without a host, and the sentence of
    // the last reply when there is none yet.
    const panel = host.querySelector('[data-testid="slime-quick-view"]');
    expect(panel?.textContent).toContain("Slime");
    expect(panel?.textContent).toContain("Waiting for a host");
    expect(panel?.textContent).toContain("The Slime has not answered yet");

    // The chip of language carries the tag and the name of the language of the Slime.
    const chip = host.querySelector('[data-testid="slime-quick-view-language"]');
    expect(chip?.textContent).toContain("English");
    expect(chip?.textContent).toContain("en-US");
    await act(async () => {
      await page.getByTestId("slime-quick-view-language").click();
    });
    await expect.element(page.getByTestId("slime-quick-view-language-menu")).toBeVisible();
    await expect
      .element(page.getByTestId("slime-quick-view-language-fr"))
      .toHaveTextContent("Français");

    // The backdrop of the menu takes the menu back before the drawer is closed.
    await act(async () => {
      await page.getByTestId("slime-quick-view-language-menu-backdrop").click();
    });
    // The chip of close closes the drawer.
    await act(async () => {
      await page.getByTestId("slime-quick-view-close").click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("draws the three bands in order, each with its count", () => {
    const waitingAgent: SlimeAgentInput & { serverId: string } = {
      ...runningAgent,
      id: "a-ask",
      status: "idle",
      title: "Ask me first",
      pendingPermissions: 1,
      serverId: "srv",
    };
    const secondRun: SlimeAgentInput & { serverId: string } = {
      ...runningAgent,
      id: "a-working-2",
      title: "Second run",
      serverId: "srv",
    };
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
    render(
      <SlimeQuickView
        agents={[waitingAgent, runningAgent, secondRun]}
        routines={[routine]}
        onClose={noop}
      />,
    );

    const waiting = host.querySelector('[data-testid="slime-quick-view-title-waiting"]');
    const conversations = host.querySelector(
      '[data-testid="slime-quick-view-title-conversations"]',
    );
    const tasks = host.querySelector('[data-testid="slime-quick-view-title-tasks"]');
    expect(waiting?.textContent).toBe("Waiting for you (1)");
    expect(conversations?.textContent).toBe("Conversations (2)");
    expect(tasks?.textContent).toBe("Automatic tasks (1)");
    expect(waiting).not.toBeNull();
    expect(conversations).not.toBeNull();
    expect(tasks).not.toBeNull();
    expect(waiting).not.toBeNull();
    expect(conversations).not.toBeNull();
    expect(tasks).not.toBeNull();
    // The order of the bands on the page: what waits, then the conversations, then the tasks.
    expect(
      waiting!.compareDocumentPosition(conversations!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(conversations!.compareDocumentPosition(tasks!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("on the surface, the bands of the column stand apart by the gap of the panel", () => {
    render(<SlimeQuickView agents={[]} routines={[]} surface onClose={noop} />);

    // The scroll of the surface is a part of the panel, not its gap: without a column of its own
    // the bands ran one into the next, a line touching the title that follows it.
    const waiting = host.querySelector('[data-testid="slime-quick-view-title-waiting"]');
    const conversations = host.querySelector(
      '[data-testid="slime-quick-view-title-conversations"]',
    );
    const tasks = host.querySelector('[data-testid="slime-quick-view-title-tasks"]');
    expect(waiting).not.toBeNull();
    expect(conversations).not.toBeNull();
    expect(tasks).not.toBeNull();
    const firstBand = waiting!.parentElement!.getBoundingClientRect();
    const secondBand = conversations!.parentElement!.getBoundingClientRect();
    const thirdBand = tasks!.parentElement!.getBoundingClientRect();
    expect(secondBand.top - firstBand.bottom).toBeGreaterThanOrEqual(10);
    expect(thirdBand.top - secondBand.bottom).toBeGreaterThanOrEqual(10);
  });

  it("Allow and Refuse answer the first request that waits, the way the chat does", async () => {
    const answered: { agentId: string; requestId: string; response: unknown }[] = [];
    const fakeClient = {
      subscribeRawMessages: () => () => {},
      respondToPermissionAndWait: async (agentId: string, requestId: string, response: unknown) => {
        answered.push({ agentId, requestId, response });
        return {};
      },
    };
    const request = (id: string, title: string): AgentPermissionRequest => ({
      id,
      provider: "test",
      name: "tool",
      kind: "tool",
      title,
    });
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client: fakeClient,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
          pendingPermissions: new Map([
            [
              "perm-1",
              { key: "perm-1", agentId: "a-ask", request: request("req-1", "Run the build") },
            ],
            [
              "perm-2",
              { key: "perm-2", agentId: "a-ask", request: request("req-2", "Write the file") },
            ],
            [
              "perm-other",
              {
                key: "perm-other",
                agentId: "a-other",
                request: request("req-other", "Close the tab"),
              },
            ],
          ]),
        },
      } as never,
    });
    render(
      <SlimeQuickView
        agents={[
          {
            ...runningAgent,
            id: "a-ask",
            status: "idle",
            title: "Ask me first",
            pendingPermissions: 2,
            serverId: "srv",
          },
          {
            ...runningAgent,
            id: "a-other",
            status: "idle",
            title: "Another conversation",
            pendingPermissions: 1,
            serverId: "srv",
          },
        ]}
        routines={[]}
        onClose={noop}
      />,
    );

    // The row reads how many wait and what is asked first.
    const row = host.querySelector('[data-testid="slime-quick-view-waiting-a-ask"]');
    expect(row?.textContent).toContain("2");
    expect(row?.textContent).toContain("Run the build");

    // An allow lets this request through once, never "always", and never reaches the other
    // conversation that waits beside it.
    await act(async () => {
      await page.getByTestId("slime-quick-view-allow-a-ask").click();
    });
    expect(answered).toEqual([
      { agentId: "a-ask", requestId: "req-1", response: { behavior: "allow" } },
    ]);

    // The daemon confirms: the first request leaves, and the row reads the next one. The store
    // write reaches the drawer through its parent, which the test redraws here.
    const nextAgents: (SlimeAgentInput & { serverId: string })[] = [
      {
        ...runningAgent,
        id: "a-ask",
        status: "idle",
        title: "Ask me first",
        pendingPermissions: 1,
        serverId: "srv",
      },
      {
        ...runningAgent,
        id: "a-other",
        status: "idle",
        title: "Another conversation",
        pendingPermissions: 1,
        serverId: "srv",
      },
    ];
    act(() => {
      useSessionStore.setState({
        sessions: {
          srv: {
            serverId: "srv",
            client: fakeClient,
            hasHydratedAgents: true,
            agents: new Map(),
            agentDetails: new Map(),
            pendingPermissions: new Map([
              [
                "perm-2",
                { key: "perm-2", agentId: "a-ask", request: request("req-2", "Write the file") },
              ],
              [
                "perm-other",
                {
                  key: "perm-other",
                  agentId: "a-other",
                  request: request("req-other", "Close the tab"),
                },
              ],
            ]),
          },
        } as never,
      });
      render(<SlimeQuickView agents={nextAgents} routines={[]} onClose={noop} />);
    });
    expect(
      host.querySelector('[data-testid="slime-quick-view-waiting-a-ask"]')?.textContent,
    ).toContain("Write the file");
    await act(async () => {
      await page.getByTestId("slime-quick-view-refuse-a-ask").click();
    });
    // Both presses answered the same conversation, and the other one got nothing.
    expect(answered.map((entry) => entry.agentId)).toEqual(["a-ask", "a-ask"]);
    expect(answered).toEqual([
      { agentId: "a-ask", requestId: "req-1", response: { behavior: "allow" } },
      {
        agentId: "a-ask",
        requestId: "req-2",
        response: { behavior: "deny", message: "Denied by user" },
      },
    ]);
  });

  it("a question draws no Allow: a permission of tool draws both buttons, and no hint stays empty", () => {
    const request = (
      id: string,
      kind: AgentPermissionRequest["kind"],
      title: string,
    ): AgentPermissionRequest => ({
      id,
      provider: "test",
      name: "tool",
      kind,
      title,
    });
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client: null,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
          pendingPermissions: new Map([
            [
              "perm-question",
              {
                key: "perm-question",
                agentId: "a-question",
                request: request("req-question", "question", "What is the plan?"),
              },
            ],
            [
              "perm-tool",
              {
                key: "perm-tool",
                agentId: "a-tool",
                request: request("req-tool", "tool", "Run the build"),
              },
            ],
            [
              "perm-nameless",
              {
                key: "perm-nameless",
                agentId: "a-nameless",
                request: {
                  id: "req-nameless",
                  provider: "test",
                  name: "",
                  kind: "tool",
                } as AgentPermissionRequest,
              },
            ],
          ]),
        },
      } as never,
    });
    const waitingAgent = (id: string, title: string): SlimeAgentInput & { serverId: string } => ({
      ...runningAgent,
      id,
      status: "idle",
      title,
      pendingPermissions: 1,
      serverId: "srv",
    });
    render(
      <SlimeQuickView
        agents={[
          waitingAgent("a-question", "Asks a question"),
          waitingAgent("a-tool", "Runs a tool"),
          waitingAgent("a-nameless", "Names nothing"),
        ]}
        routines={[]}
        onClose={noop}
      />,
    );

    // The server refuses a bare allow on a question, and its chat answers in a form: the drawer
    // draws the refusal alone.
    const questionRow = host.querySelector('[data-testid="slime-quick-view-waiting-a-question"]');
    expect(
      questionRow?.querySelector('[data-testid="slime-quick-view-allow-a-question"]'),
    ).toBeNull();
    expect(
      questionRow?.querySelector('[data-testid="slime-quick-view-refuse-a-question"]'),
    ).not.toBeNull();
    expect(questionRow?.textContent).toContain("What is the plan?");

    const toolRow = host.querySelector('[data-testid="slime-quick-view-waiting-a-tool"]');
    expect(toolRow?.querySelector('[data-testid="slime-quick-view-allow-a-tool"]')).not.toBeNull();
    expect(toolRow?.querySelector('[data-testid="slime-quick-view-refuse-a-tool"]')).not.toBeNull();

    // A request that names nothing reads the general sentence, never an empty line.
    const namelessRow = host.querySelector('[data-testid="slime-quick-view-waiting-a-nameless"]');
    expect(namelessRow?.textContent).toContain("A request waits for an answer");
  });

  it("the send button sends the draft to the target the model computes, and nothing when it is empty", async () => {
    syncTestHosts(["srv"]);
    setHostRuntimeState("srv", {
      connectionStatus: "online",
      client: (() => {
        const client = new DaemonClient({
          url: "ws://127.0.0.1:1/slime-quick-view-send-test",
          clientId: "slime-quick-view-send-test",
          reconnect: { enabled: false },
        });
        Object.assign(client, {
          getProjectOverview: async () => ({
            error: null,
            projects: [{ projectId: "prj-1", rootPath: "/home/amy/dev/app", displayName: "demo" }],
          }),
        });
        return client;
      })(),
    });
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client: null,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
          serverInfo: { features: { projectManagement: true } },
          workspaces: new Map([
            [
              "ws-1",
              {
                id: "ws-1",
                projectId: "prj-1",
                projectDisplayName: "demo",
                projectRootPath: "/home/amy/dev/app",
                workspaceDirectory: "/home/amy/dev/app",
                lastUserMessageAt: null,
                createdAt: null,
              },
            ],
          ]),
        },
      } as never,
    });
    const bridge = stubNavigateMainWindow();
    render(<SlimeQuickView agents={[]} routines={[]} surface onClose={noop} />);

    // The projects of the host arrive: the chip of project draws with them.
    for (
      let spins = 0;
      spins < 100 && host.querySelector('[data-testid="slime-quick-view-project-picker"]') === null;
      spins += 1
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await act(async () => {
      await page.getByTestId("slime-quick-view-project-picker").click();
    });
    await expect.element(page.getByTestId("slime-quick-view-project-prj-1")).toBeVisible();
    await act(async () => {
      await page.getByTestId("slime-quick-view-project-prj-1").click();
    });

    // An empty draft holds the send button down, and pressing enter on it sends nothing.
    const send = page.getByTestId("slime-quick-view-send");
    await expect.element(send).toBeDisabled();
    await submitOrder("");
    expect(useDraftStore.getState().drafts).toEqual({});

    // A typed draft goes to the first workspace at the root of the chosen project.
    await typeOrder("check the nightly run");
    await expect.element(send).toBeEnabled();
    await act(async () => {
      await send.click();
    });
    const drafts = useDraftStore.getState().drafts;
    const staged = Object.entries(drafts).find(([key]) => key !== NEW_WORKSPACE_DRAFT_KEY);
    expect(staged?.[1]?.input.text).toBe("check the nightly run");
    expect(staged?.[0]).toContain("srv");
    expect(bridge.routes).toHaveLength(1);
    expect(bridge.routes[0]?.startsWith(buildHostWorkspaceRoute("srv", "ws-1"))).toBe(true);
  });

  it("the microphone held past a tap ends its talk at the release", async () => {
    syncTestHosts(["srv"]);
    const talk = fakeTalk();
    render(<SlimeQuickView agents={[]} routines={[]} talk={talk.controller} onClose={noop} />);

    // A press held past the length of a tap: the release ends the talk at once, whatever the
    // silence would say. The delay of the click is the length of the hold, on the real pointer.
    await act(async () => {
      await page.getByTestId("slime-quick-view-dictate").click({ delay: TALK_TAP_MAX_MS + 120 });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.starts).toEqual([{ targetKey: SLIME_TALK_TARGET }]);
    expect(talk.confirms()).toBe(1);
    expect(talk.controller.getState()).toBe("ending");
  });

  it("a press on the microphone while a talk runs ends it: the owner is never trapped", async () => {
    syncTestHosts(["srv"]);
    const talk = fakeTalk();
    render(<SlimeQuickView agents={[]} routines={[]} talk={talk.controller} onClose={noop} />);

    // A first press begins a talk of the press mode.
    await act(async () => {
      await page.getByTestId("slime-quick-view-dictate").click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.controller.getState()).toBe("listening");

    // A second press begins nothing: it ends the talk that runs, the way the toggle of the
    // shortcut does.
    await act(async () => {
      await page.getByTestId("slime-quick-view-dictate").click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.starts).toHaveLength(1);
    expect(talk.confirms()).toBe(1);
    expect(talk.controller.getState()).toBe("ending");
  });

  it("an assistive click alone talks in the press mode, and the silence ends it", async () => {
    syncTestHosts(["srv"]);
    const talk = fakeTalk();
    render(<SlimeQuickView agents={[]} routines={[]} talk={talk.controller} onClose={noop} />);
    const button = host.querySelector('[data-testid="slime-quick-view-dictate"]');
    if (!button) throw new Error("the composer of the quick view has no talk button");

    // VoiceOver or TalkBack sends the click alone: no press in came before it, and a talk of
    // the press mode begins all the same.
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.starts).toEqual([{ targetKey: SLIME_TALK_TARGET }]);
    expect(talk.controller.getState()).toBe("listening");

    // The press mode owns the end: the silence after a word confirms the talk with no release,
    // and the final transcript comes back blank (nothing was transcribed): the talk is idle.
    talk.partial("an order spoken by voice");
    talk.advance(TALK_SILENCE_MS);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(talk.confirms()).toBe(1);
    expect(talk.controller.deliverFinal("   ")).toBe(true);
    expect(talk.controller.getState()).toBe("idle");

    // The label says a press ends it, and an assistive click toggles: a second click begins a
    // talk again, and a third ends it.
    for (const [starts, confirms] of [
      [2, 1],
      [2, 2],
    ] as const) {
      await act(async () => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(talk.starts).toHaveLength(starts);
      expect(talk.confirms()).toBe(confirms);
    }
    expect(talk.controller.getState()).toBe("ending");
  });

  it("a click whose press is long gone toggles: a stale stamp is not the pointer's own", async () => {
    syncTestHosts(["srv"]);
    const talk = fakeTalk();
    render(<SlimeQuickView agents={[]} routines={[]} talk={talk.controller} onClose={noop} />);
    const button = host.querySelector('[data-testid="slime-quick-view-dictate"]');
    if (!button) throw new Error("the composer of the quick view has no talk button");

    // A hold released past the length of a tap: the talk confirms, and the stamp of its press
    // is on the control.
    await act(async () => {
      await page.getByTestId("slime-quick-view-dictate").click({ delay: TALK_TAP_MAX_MS + 120 });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.controller.getState()).toBe("ending");

    // The release produced no second click, and the stamp goes stale: an assistive click after
    // the window toggles instead of being swallowed, and cancels the talk that confirms.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TALK_CLICK_WINDOW_MS));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.cancels()).toBe(1);
    expect(talk.controller.getState()).toBe("idle");
  });

  it("a press while the talk confirms cancels it, so the microphone never stays open", async () => {
    syncTestHosts(["srv"]);
    const talk = fakeTalk();
    render(<SlimeQuickView agents={[]} routines={[]} talk={talk.controller} onClose={noop} />);

    // A hold released past the length of a tap: the talk waits on its final transcript.
    await act(async () => {
      await page.getByTestId("slime-quick-view-dictate").click({ delay: TALK_TAP_MAX_MS + 120 });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.controller.getState()).toBe("ending");

    // A press while it confirms cancels: the final that still arrives belongs to no talk.
    await act(async () => {
      await page.getByTestId("slime-quick-view-dictate").click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(talk.cancels()).toBe(1);
    expect(talk.controller.getState()).toBe("idle");
    expect(talk.sent).toEqual([]);
  });

  it("the field of the composer still takes its order by keyboard", async () => {
    syncTestHosts(["srv"]);
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
    await typeOrder("a typed order");
    await expect.element(page.getByTestId("slime-quick-view-send")).toBeEnabled();
  });

  it("on the surface, a conversation and a task open in a main window through the bridge", async () => {
    seedAgentWithWorkspace("ws-1");
    const bridge = stubNavigateMainWindow();
    const routerCalls = captureRouterCalls();
    try {
      render(
        <SlimeQuickView
          agents={[{ ...runningAgent, serverId: "srv" }]}
          routines={[routine]}
          surface
          onClose={noop}
        />,
      );

      await act(async () => {
        await page.getByRole("button", { name: "Agent on the loose" }).click();
      });
      await act(async () => {
        await page.getByRole("button", { name: "Daily check" }).click();
      });
    } finally {
      routerCalls.restore();
    }

    expect(bridge.routes).toEqual([
      buildHostAgentDetailRoute("srv", "a-working", "ws-1"),
      "/schedules",
    ]);
    expect(routerCalls.calls).toEqual([]);
  });

  it("outside the desktop, a conversation and a task still open in the window itself", async () => {
    const routerCalls = captureRouterCalls();
    try {
      render(
        <SlimeQuickView
          agents={[{ ...runningAgent, serverId: "srv" }]}
          routines={[routine]}
          onClose={noop}
        />,
      );

      // The agent is unknown to the session store: the deep link route carries it.
      await act(async () => {
        await page.getByRole("button", { name: "Agent on the loose" }).click();
      });
      await act(async () => {
        await page.getByRole("button", { name: "Daily check" }).click();
      });
    } finally {
      routerCalls.restore();
    }

    expect(routerCalls.calls).toEqual([
      buildHostAgentDetailRoute("srv", "a-working"),
      "/schedules",
    ]);
  });

  it("on the surface, an order goes to the New workspace flow of a main window", async () => {
    const bridge = stubNavigateMainWindow();
    const routerCalls = captureRouterCalls();
    try {
      render(<SlimeQuickView agents={[]} routines={[]} surface onClose={noop} />);

      await submitOrder("check the nightly run");
    } finally {
      routerCalls.restore();
    }

    expect(bridge.routes).toEqual(["/new"]);
    expect(routerCalls.calls).toEqual([]);
    // The staged draft carries the order to the New workspace screen, wherever it opens.
    useDraftStore.getState().flushDraftText(NEW_WORKSPACE_DRAFT_KEY);
    expect(useDraftStore.getState().drafts[NEW_WORKSPACE_DRAFT_KEY]?.input.text).toBe(
      "check the nightly run",
    );
    expect(useDraftStore.getState().drafts[SLIME_COMPOSER_DRAFT_KEY]).toBeUndefined();
  });

  it("on the surface, a bridge that refuses or fails the route leaves the window where it is", async () => {
    seedAgentWithWorkspace("ws-1");
    const bridge = stubNavigateMainWindow(async () => false);
    const routerCalls = captureRouterCalls();
    try {
      render(
        <SlimeQuickView
          agents={[{ ...runningAgent, serverId: "srv" }]}
          routines={[routine]}
          surface
          onClose={noop}
        />,
      );

      await act(async () => {
        await page.getByRole("button", { name: "Daily check" }).click();
      });
      // The next ask fails instead of refusing: the window stays all the same.
      bridge.fail();
      await act(async () => {
        await page.getByRole("button", { name: "Daily check" }).click();
      });
    } finally {
      routerCalls.restore();
    }

    expect(bridge.routes).toEqual(["/schedules", "/schedules"]);
    expect(routerCalls.calls).toEqual([]);
  });

  it("asks a host without the projects for nothing", async () => {
    const withoutProjects = { reads: 0 };
    seedProjectHost(withoutProjects, false);
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(withoutProjects.reads).toBe(0);
  });

  it("asks the overview of a host that carries the projects", async () => {
    const withProjects = { reads: 0 };
    seedProjectHost(withProjects, true);
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
    await act(async () => {
      for (let spins = 0; spins < 100 && withProjects.reads === 0; spins += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(withProjects.reads).toBeGreaterThanOrEqual(1);
  });

  it("a reply that arrives while the drawer is closed shows at its next opening", () => {
    /** A host client whose raw messages a test emits by hand. */
    const listeners = new Set<(message: never) => void>();
    const fakeClient = {
      subscribeRawMessages(listener: (message: never) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    useSessionStore.setState({
      sessions: {
        srv: {
          serverId: "srv",
          client: fakeClient,
          hasHydratedAgents: true,
          agents: new Map(),
          agentDetails: new Map(),
        },
      } as never,
    });
    const panelText = (): string =>
      host.querySelector('[data-testid="slime-quick-view"]')?.textContent ?? "";

    // The agent that answers is the brain of the Slime: only its replies reach the band.
    knowSlimeAgent("a-reply", null);
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
    expect(panelText()).toContain("The Slime has not answered yet");

    // The drawer closes: the keeper of the window keeps listening on its own.
    act(() => {
      root.render(<QueryClientProvider client={appQueryClient}>{null}</QueryClientProvider>);
    });
    expect(host.querySelector('[data-testid="slime-quick-view"]')).toBeNull();

    // An agent ends a turn while the drawer is closed: the reply is heard, and kept.
    act(() => {
      for (const listener of listeners) {
        listener({
          type: "agent_stream",
          payload: {
            agentId: "a-reply",
            timestamp: "2026-12-29T12:00:00.000Z",
            event: {
              type: "timeline",
              provider: "test",
              turnId: "turn-1",
              item: { type: "assistant_message", text: "The build is green.", messageId: "m-1" },
            },
          },
        } as never);
        listener({
          type: "agent_stream",
          payload: {
            agentId: "a-reply",
            timestamp: "2026-12-29T12:00:01.000Z",
            event: { type: "turn_completed", provider: "test", turnId: "turn-1" },
          },
        } as never);
      }
    });

    // The drawer opens again: it reads the reply heard while it was closed.
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
    expect(panelText()).toContain("The build is green.");
  });

  it("a conversation that runs reads its project as its detail, and no idleness line without one", () => {
    const renderWithWorkspace = (withWorkspace: boolean): void => {
      useSessionStore.setState({
        sessions: {
          srv: {
            serverId: "srv",
            client: null,
            hasHydratedAgents: true,
            agents: new Map([
              [
                "a-working",
                withWorkspace ? { ...runningAgent, workspaceId: "ws-1" } : { ...runningAgent },
              ],
            ]),
            agentDetails: new Map(),
            workspaces: withWorkspace
              ? new Map([["ws-1", { id: "ws-1", projectId: "prj-1", projectDisplayName: "demo" }]])
              : undefined,
          },
        } as never,
      });
      render(
        <SlimeQuickView
          agents={[{ ...runningAgent, serverId: "srv" }]}
          routines={[]}
          now="2026-12-29T12:00:00.000Z"
          onClose={noop}
        />,
      );
    };

    // With a project the row reads the name of the project.
    renderWithWorkspace(true);
    expect(host.querySelector('[data-testid="slime-quick-view"]')?.textContent).toContain("demo");

    // The same agent, whose workspace has no name of project: the row says Running, and no
    // idleness line says the opposite.
    renderWithWorkspace(false);
    const text = host.querySelector('[data-testid="slime-quick-view"]')?.textContent ?? "";
    expect(text).toContain("Running");
    expect(text).not.toContain("demo");
    expect(text).not.toContain("Idle");
  });

  it("an order on a host that carries the brain goes to the agent of the Slime, and stages no draft", async () => {
    const brain = fakeBrainClient("ready");
    seedBrainHost(brain, { slimeAgent: true, projectManagement: true });
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);

    // The mount asked for the agent in the background: the store of the window knows it.
    await act(async () => {
      for (
        let spins = 0;
        spins < 100 && slimeAssistantAgentStore.getState().agent === null;
        spins += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    expect(brain.asks).toHaveLength(1);

    await submitOrder("check the nightly run");
    // The ask went to the agent of the Slime, the way the chat sends it, with no project named.
    await expect
      .poll(() => brain.sends)
      .toEqual([{ agentId: "a-slime", text: "check the nightly run" }]);
    // No draft anywhere, the field was emptied, and the drawer stays open for the reply.
    expect(useDraftStore.getState().drafts).toEqual({});
    const input = host.querySelector<HTMLTextAreaElement>(
      '[data-testid="slime-quick-view-composer-input"]',
    );
    expect(input?.value).toBe("");
    expect(host.querySelector('[data-testid="slime-quick-view"]')).not.toBeNull();
  });

  it("an order whose model does not answer stages the draft, and the band says why with its button", async () => {
    const brain = fakeBrainClient("key-missing");
    seedBrainHost(brain, { slimeAgent: true, projectManagement: true });
    const bridge = stubNavigateMainWindow();
    render(<SlimeQuickView agents={[]} routines={[]} surface onClose={noop} />);

    await submitOrder("check the nightly run");
    // The order falls back to the draft of today, on the surface of the floating window. The
    // ask that may create the agent carries the approvals; the ask of the drawer's mount, once
    // the settings are loaded, finds the agent the submit created and asks nothing again.
    await expect.poll(() => brain.asks.length).toBeGreaterThanOrEqual(1);
    const askCarriesApprovals = brain.asks.every((ask) => ask.approvals === "full");
    expect(askCarriesApprovals).toBe(true);
    await act(async () => {
      for (let spins = 0; spins < 100; spins += 1) {
        if (Object.keys(useDraftStore.getState().drafts).length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    useDraftStore.getState().flushDraftText(NEW_WORKSPACE_DRAFT_KEY);
    expect(useDraftStore.getState().drafts[NEW_WORKSPACE_DRAFT_KEY]?.input.text).toBe(
      "check the nightly run",
    );
    expect(bridge.routes).toEqual(["/new"]);
    expect(host.textContent).toContain("The provider has no key: the first ask would fail");
    // The button opens the page of the Slime in the settings of a main window.
    await act(async () => {
      await page.getByTestId("slime-quick-view-open-settings").click();
    });
    expect(bridge.routes).toEqual(["/new", "/settings/slime"]);
  });

  it("the band carries the last reply of the agent of the Slime, and never one of the sessions", () => {
    const brain = fakeBrainClient("ready");
    seedBrainHost(brain, { slimeAgent: true });
    knowSlimeAgent("a-slime");
    const panelText = (): string =>
      host.querySelector('[data-testid="slime-quick-view"]')?.textContent ?? "";
    const lastReplyText = (): string =>
      host.querySelector('[data-testid="slime-quick-view-last-reply"]')?.textContent ?? "";
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);

    // An older reply of the Slime first, so the test proves on its own that the latest wins.
    act(() => {
      brain.client.emit({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T11:00:00.000Z",
          event: {
            type: "timeline",
            provider: "test",
            turnId: "t0",
            item: { type: "assistant_message", text: "An older answer.", messageId: "m0" },
          },
        },
      } as never);
      brain.client.emit({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T11:00:01.000Z",
          event: { type: "turn_completed", provider: "test", turnId: "t0" },
        },
      } as never);
    });
    expect(lastReplyText()).toBe("An older answer.");

    act(() => {
      brain.client.emit({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T12:00:00.000Z",
          event: {
            type: "timeline",
            provider: "test",
            turnId: "t1",
            item: { type: "assistant_message", text: "The nightly run is green.", messageId: "m1" },
          },
        },
      } as never);
      brain.client.emit({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T12:00:01.000Z",
          event: { type: "turn_completed", provider: "test", turnId: "t1" },
        },
      } as never);
      // A session answers at the same moment: its reply is not the Slime's own.
      brain.client.emit({
        type: "agent_stream",
        payload: {
          agentId: "a-other",
          timestamp: "2026-12-29T12:00:02.000Z",
          event: {
            type: "timeline",
            provider: "test",
            turnId: "t2",
            item: { type: "assistant_message", text: "A session answer", messageId: "m2" },
          },
        },
      } as never);
      brain.client.emit({
        type: "agent_stream",
        payload: {
          agentId: "a-other",
          timestamp: "2026-12-29T12:00:03.000Z",
          event: { type: "turn_completed", provider: "test", turnId: "t2" },
        },
      } as never);
    });
    // The line of the reply reads the reply alone, and the latest one.
    expect(lastReplyText()).toBe("The nightly run is green.");
    // The keeper of the window holds the latest reply of the Slime alone, and a session never
    // reaches the band: not the answer of the other agent, and no older reply in its place.
    expect(panelText()).not.toContain("A session answer");
    expect(panelText()).not.toContain("An older answer.");
  });

  it("Open the conversation opens the conversation: its agent route, in a main window or in this one", async () => {
    knowSlimeAgent("a-slime", "ws-slime");
    // The host names the server the conversation of the Slime lives on.
    syncTestHosts(["srv"]);
    const bridge = stubNavigateMainWindow();
    render(<SlimeQuickView agents={[]} routines={[]} surface onClose={noop} />);

    await act(async () => {
      await page.getByTestId("slime-quick-view-open-conversation").click();
    });
    // The conversation of the Slime opens like a row opens theirs: the agent detail route.
    expect(bridge.routes).toEqual([buildHostAgentDetailRoute("srv", "a-slime", "ws-slime")]);

    // Without a workspace the store knows, the agent detail route carries the agent alone.
    knowSlimeAgent("a-slime", null);
    render(<SlimeQuickView agents={[]} routines={[]} surface onClose={noop} />);
    await act(async () => {
      await page.getByTestId("slime-quick-view-open-conversation").click();
    });
    expect(bridge.routes).toEqual([
      buildHostAgentDetailRoute("srv", "a-slime", "ws-slime"),
      buildHostAgentDetailRoute("srv", "a-slime", undefined),
    ]);
  });

  it("outside the surface, Open the conversation opens in the window itself", async () => {
    knowSlimeAgent("a-slime", "ws-slime");
    syncTestHosts(["srv"]);
    const routerCalls = captureRouterCalls();
    try {
      render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
      await act(async () => {
        await page.getByTestId("slime-quick-view-open-conversation").click();
      });
    } finally {
      routerCalls.restore();
    }
    // The agent of the Slime is a background agent no session list holds: the window that takes
    // the deep link route resolves the agent on its own.
    expect(routerCalls.calls).toEqual([buildHostAgentDetailRoute("srv", "a-slime")]);
  });

  it("Open paseo hands a main window the root route, and closes the quick view", async () => {
    const bridge = stubNavigateMainWindow();
    closesAsked.count = 0;
    render(<SlimeQuickView agents={[]} routines={[]} surface onClose={countClose} />);

    await act(async () => {
      await page.getByTestId("slime-quick-view-open-paseo").click();
    });

    // The root route: the window that takes it opens on its own startup route. The quick view
    // closes, as it does for every row that opens something.
    expect(bridge.routes).toEqual(["/"]);
    expect(closesAsked.count).toBe(1);
  });

  it("outside the surface, Open paseo opens the root route in the window itself", async () => {
    const routerCalls = captureRouterCalls();
    try {
      render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
      await act(async () => {
        await page.getByTestId("slime-quick-view-open-paseo").click();
      });
    } finally {
      routerCalls.restore();
    }
    expect(routerCalls.calls).toEqual(["/"]);
  });

  it("a turn of the brain of the Slime says thinking, and its agent is no session of the bands", async () => {
    const brain = fakeBrainClient("ready");
    seedBrainHost(brain, { slimeAgent: true });
    knowSlimeAgent("a-slime", "ws-slime");
    const slimeRow: SlimeAgentInput & { serverId: string } = {
      ...runningAgent,
      id: "a-slime",
      status: "idle",
      title: "The brain of the Slime",
      serverId: "srv",
    };
    // The row is handed in as a parent would, so the drawer itself proves the exclusion.
    render(<SlimeQuickView agents={[slimeRow]} routines={[]} onClose={noop} />);

    // A background agent sends its turn events to the subscribers of its timeline alone: the
    // follow asked for the timeline, and its turn_started is what wears the thinking mood.
    expect(brain.follows).toEqual(["a-slime"]);
    await act(async () => {
      brain.handlerOf()?.({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T12:00:00.000Z",
          event: { type: "turn_started", provider: "test" },
        },
      } as never);
    });

    const text = host.querySelector('[data-testid="slime-quick-view"]')?.textContent ?? "";
    expect(text).toContain("Thinking");
    // Not a band, not a count: nothing lists the brain, and nothing needs the owner for it.
    expect(text).not.toContain("The brain of the Slime");
    expect(host.querySelector('[data-testid="slime-quick-view-title-waiting"]')?.textContent).toBe(
      "Waiting for you",
    );
    expect(
      host.querySelector('[data-testid="slime-quick-view-title-conversations"]')?.textContent,
    ).toBe("Conversations");

    // The turn ends: the thinking goes with it, back to what the sessions say.
    await act(async () => {
      brain.handlerOf()?.({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T12:00:05.000Z",
          event: { type: "turn_completed", provider: "test" },
        },
      } as never);
    });
    const textAfter = host.querySelector('[data-testid="slime-quick-view"]')?.textContent ?? "";
    expect(textAfter).not.toContain("Thinking");
    expect(textAfter).toContain("Ready");
  });

  it("a permission that waits on the Slime itself is a row of its own, asked and answered", async () => {
    const brain = fakeBrainClient("ready");
    seedBrainHost(brain, { slimeAgent: true });
    knowSlimeAgent("a-slime", "ws-slime");
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);

    // The follow asked for the timeline of the agent of the Slime.
    expect(brain.follows).toEqual(["a-slime"]);

    // A permission of the Slime's own arrives on its stream, after its turn started (the real
    // order of the two events): the row of the Slime appears.
    const request = {
      id: "req-slime",
      provider: "test",
      name: "shell",
      kind: "tool",
      title: "Run the nightly build",
    } as AgentPermissionRequest;
    await act(async () => {
      brain.handlerOf()?.({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T11:59:59.000Z",
          event: { type: "turn_started", provider: "test" },
        },
      } as never);
      brain.handlerOf()?.({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T12:00:00.000Z",
          event: { type: "permission_requested", provider: "test", request },
        },
      } as never);
    });
    expect(host.textContent).toContain("Slime");
    expect(host.textContent).toContain("Run the nightly build");
    // The line of status says that the Slime waits for its owner, like a session would, and the
    // thinking never covers the waiting: what waits on its owner is the thing it shows.
    expect(host.textContent).toContain("1 approval waiting");
    expect(host.textContent).not.toContain("Thinking");

    // The allow answers the permission of the Slime, the way the rows of the sessions answer.
    await act(async () => {
      await page.getByTestId("slime-quick-view-allow-a-slime").click();
    });
    expect(brain.answers).toEqual([
      { agentId: "a-slime", requestId: "req-slime", response: { behavior: "allow" } },
    ]);
    // The daemon confirms the allow: the permission leaves the follow of the stream.
    await act(async () => {
      brain.handlerOf()?.({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T12:00:01.000Z",
          event: {
            type: "permission_resolved",
            provider: "test",
            requestId: "req-slime",
            resolution: { behavior: "allow" },
          },
        },
      } as never);
    });

    // A second permission takes its place, and the refusal answers the refusal.
    const second = { ...request, id: "req-slime-2", title: "Write the file" };
    await act(async () => {
      brain.handlerOf()?.({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T12:00:01.000Z",
          event: { type: "permission_requested", provider: "test", request: second },
        },
      } as never);
    });
    await act(async () => {
      await page.getByTestId("slime-quick-view-refuse-a-slime").click();
    });
    expect(brain.answers).toEqual([
      { agentId: "a-slime", requestId: "req-slime", response: { behavior: "allow" } },
      {
        agentId: "a-slime",
        requestId: "req-slime-2",
        response: { behavior: "deny", message: "Denied by user" },
      },
    ]);

    // Nothing waits any more: the row of the Slime leaves, and the status goes back.
    await act(async () => {
      brain.handlerOf()?.({
        type: "agent_stream",
        payload: {
          agentId: "a-slime",
          timestamp: "2026-12-29T12:00:02.000Z",
          event: {
            type: "permission_resolved",
            provider: "test",
            requestId: "req-slime-2",
            resolution: { behavior: "deny", message: "Denied by user" },
          },
        },
      } as never);
    });
    expect(host.querySelector('[data-testid="slime-quick-view-waiting-a-slime"]')).toBeNull();
    expect(host.querySelector('[data-testid="slime-quick-view-title-waiting"]')?.textContent).toBe(
      "Waiting for you",
    );
  });

  it("a send the host refused gives the order back to the field", async () => {
    const brain = fakeBrainClient("ready");
    seedBrainHost(brain, { slimeAgent: true, projectManagement: true });
    knowSlimeAgent("a-slime", "ws-slime");
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
    brain.refuseSends();

    await submitOrder("check the nightly run");
    // The ask went out and was refused: the field holds the order again, for a second send.
    await expect.poll(() => brain.asks.length).toBeGreaterThanOrEqual(1);
    await act(async () => {
      for (let spins = 0; spins < 100; spins += 1) {
        const input = host.querySelector<HTMLTextAreaElement>(
          '[data-testid="slime-quick-view-composer-input"]',
        );
        if (input?.value === "check the nightly run") break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    });
    const input = host.querySelector<HTMLTextAreaElement>(
      '[data-testid="slime-quick-view-composer-input"]',
    );
    expect(input?.value).toBe("check the nightly run");
    expect(brain.sends).toEqual([]);
    expect(useDraftStore.getState().drafts).toEqual({});
  });

  it("the sentence of the readiness survives a close and a reopen, asked once", async () => {
    const brain = fakeBrainClient("key-missing");
    seedBrainHost(brain, { slimeAgent: true });
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);

    // The mount asked once and the store learned the agent, whose model does not answer.
    await expect.poll(() => brain.asks).toHaveLength(1);
    expect(host.textContent).toContain("The provider has no key: the first ask would fail");

    // The drawer closes (the fallback flow closed it) and opens again: the store answers the
    // band, and no second ask went out for an agent the window already knows.
    act(() => {
      root.render(<QueryClientProvider client={appQueryClient}>{null}</QueryClientProvider>);
    });
    expect(host.querySelector('[data-testid="slime-quick-view"]')).toBeNull();
    render(<SlimeQuickView agents={[]} routines={[]} onClose={noop} />);
    expect(brain.asks).toHaveLength(1);
    expect(host.textContent).toContain("The provider has no key: the first ask would fail");
    expect(host.querySelector('[data-testid="slime-quick-view-open-settings"]')).not.toBeNull();
  });
});
