import { QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { router } from "expo-router";
import { createRegistriesRoot } from "@/core-actions/testing";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { queryClient as appQueryClient } from "@/data/query-client";
import { useDraftStore } from "@/stores/draft-store";
import { NEW_WORKSPACE_DRAFT_KEY } from "@/stores/draft-keys";
import { useSessionStore } from "@/stores/session-store";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { ProjectPickerButton, SLIME_COMPOSER_DRAFT_KEY, SlimeQuickView } from "./SlimeQuickView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const noop = () => {};

// A routine that waits for its owner: the quick view lists it with the word that opens its page.
const routine = {
  scheduleId: "sch_daily_check",
  title: "Daily check",
  outcome: "waiting",
  nextRunAt: null,
} as const;

// A running agent of one server, with the workspace the session store knows it by.
const runningAgent = {
  id: "a-working",
  status: "running",
  title: "Agent on the loose",
  lastActivityAt: new Date("2026-12-28T10:00:00.000Z").toISOString(),
  pendingPermissions: 0,
  archived: false,
} as const;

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
function stubNavigateMainWindow(): { routes: string[] } {
  const routes: string[] = [];
  vi.stubGlobal("paseoDesktop", {
    slime: {
      navigateMainWindow: async (route: string) => {
        routes.push(route);
        return true;
      },
    },
  });
  return { routes };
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

/** Types an order into the composer of the quick view and sends it with Enter, as typed. */
async function submitOrder(text: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('[data-testid="slime-quick-view"] input');
  if (!input) throw new Error("the composer of the quick view has no input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("expected the native value setter");
  await act(async () => {
    setter.call(input, text);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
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
});

function render(node: React.ReactElement): void {
  act(() => root.render(<QueryClientProvider client={appQueryClient}>{node}</QueryClientProvider>));
}

describe("the quick view of the Slime", () => {
  it("holds no button inside another: a task is one row that says what it opens", () => {
    render(<SlimeQuickView agents={[]} routines={[routine]} onClose={noop} />);

    expect(document.querySelectorAll("button button")).toHaveLength(0);
    const row = host.querySelector('[data-testid="slime-quick-view"] [role="button"]');
    expect(row?.textContent).toContain("Report");
    expect(row?.textContent).toContain("Daily check");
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
    await page.getByTestId("slime-quick-view-project-picker").click();
    await expect.element(page.getByRole("menuitem", { name: "demo" })).toBeVisible();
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
});
