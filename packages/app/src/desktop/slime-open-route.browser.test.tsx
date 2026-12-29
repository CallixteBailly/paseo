import React, { act, useLayoutEffect, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  BaseNavigationContainer,
  createNavigationContainerRef,
  NavigationIndependentTree,
} from "expo-router/react-navigation";
import type {
  NavigationContainerRefWithCurrent,
  ParamListBase,
} from "expo-router/react-navigation";
import { router } from "expo-router/build/imperative-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerWorkspaceRouteNavigationRef } from "@/navigation/workspace-route-navigation";
import {
  createInitialNavigationStateFromPathname,
  createRealStack,
} from "@/navigation/route-location/testing";
import { installRouteLeavePopStateGuard } from "@/navigation/route-leave-guard";
import { SlimeOpenRouteListener } from "./slime-open-route";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The app installs this before Expo Router listens to browser history.
installRouteLeavePopStateGuard();

interface FakeShell {
  /** The handlers the events of the shell carry, by event name. */
  handlers: Map<string, (payload: unknown) => void>;
  /** The routes the handshake hands back, in the order the shell queued them. */
  readyQueue: string[];
  /** Makes the first attempt to reach the shell fail, so the listener retries. */
  failOnce: boolean;
}

function stubShell(): FakeShell {
  const shell: FakeShell = { handlers: new Map(), readyQueue: [], failOnce: false };
  vi.stubGlobal("paseoDesktop", {
    slime: {
      routeReady: async () => shell.readyQueue.shift() ?? null,
    },
    events: {
      on: async (event: string, handler: (payload: unknown) => void) => {
        if (shell.failOnce) {
          shell.failOnce = false;
          throw new Error("the shell is not reachable yet");
        }
        shell.handlers.set(event, handler);
        return () => {
          shell.handlers.delete(event);
        };
      },
    },
  });
  return shell;
}

/** The routes the listener hands to the router of this window, captured by hand. */
function captureRouterNavigation(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const navigate = router.navigate;
  router.navigate = ((href: unknown) => {
    calls.push(String(href));
  }) as typeof router.navigate;
  return {
    calls,
    restore: () => {
      router.navigate = navigate;
    },
  };
}

function EmptyScreen(): null {
  return null;
}

const Stack = createRealStack();
const navigationRef =
  createNavigationContainerRef<ParamListBase>() as unknown as NavigationContainerRefWithCurrent<ReactNavigation.RootParamList>;
const INITIAL_STATE = createInitialNavigationStateFromPathname("/");

/** A real container whose host route the workspace dispatcher targets, as the app's own is. */
function App({ children }: { children?: ReactNode }): ReactElement {
  useLayoutEffect(() => registerWorkspaceRouteNavigationRef(navigationRef), []);
  return (
    <NavigationIndependentTree>
      <BaseNavigationContainer ref={navigationRef as never} initialState={INITIAL_STATE as never}>
        <Stack.Navigator initialRouteName="h/[serverId]">
          <Stack.Screen name="index" component={EmptyScreen} />
          <Stack.Screen name="h/[serverId]" component={EmptyScreen} />
          <Stack.Screen name="schedules" component={EmptyScreen} />
          <Stack.Screen name="new" component={EmptyScreen} />
        </Stack.Navigator>
        {children}
      </BaseNavigationContainer>
    </NavigationIndependentTree>
  );
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** The names of the routes the root stack holds, in order. */
const routeNames = (): string[] => navigationRef.getRootState().routes.map((route) => route.name);

/** The params the root stack holds for its host route, once a workspace route dispatched. */
const hostRouteParams = (): Record<string, unknown> | null => {
  const route = navigationRef.getRootState().routes.find((entry) => entry.name === "h/[serverId]");
  return (route?.params as Record<string, unknown> | undefined) ?? null;
};

async function settle(ms = 60): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe("the listener of the routes the quick view opens", () => {
  it("navigates this window for a workspace route, another route, and an unknown host", async () => {
    const shell = stubShell();
    const routerCalls = captureRouterNavigation();
    try {
      act(() => {
        root.render(
          <App>
            <SlimeOpenRouteListener />
          </App>,
        );
      });
      await settle();
      expect(shell.handlers.has("slime-open-route")).toBe(true);

      // A host workspace keeps its stack invariants through the workspace dispatcher: the host
      // route carries the workspace and the open intent it was given.
      await act(async () => {
        shell.handlers.get("slime-open-route")?.({
          route: "/h/srv/workspace/ws-1?open=draft%3Adraft-1",
        });
      });
      expect(hostRouteParams()).toMatchObject({
        serverId: "srv",
        screen: "workspace/[workspaceId]/index",
        params: { serverId: "srv", workspaceId: "ws-1" },
      });

      // Any other route of the quick view navigates as a deep link does.
      await act(async () => {
        shell.handlers.get("slime-open-route")?.({ route: "/schedules" });
      });
      expect(routerCalls.calls).toEqual(["/schedules"]);

      // A host this window does not know still takes the route: the window navigates, and its own
      // unknown-host guard decides what the screen becomes.
      await act(async () => {
        shell.handlers.get("slime-open-route")?.({ route: "/h/other/workspace/ws-9" });
      });
      expect(hostRouteParams()).toMatchObject({
        serverId: "other",
        screen: "workspace/[workspaceId]/index",
      });
      expect(routerCalls.calls).toEqual(["/schedules"]);
    } finally {
      routerCalls.restore();
    }
  });

  it("refuses a payload that is no route of the app", async () => {
    const shell = stubShell();
    const routerCalls = captureRouterNavigation();
    try {
      act(() => {
        root.render(
          <App>
            <SlimeOpenRouteListener />
          </App>,
        );
      });
      await settle();

      await act(async () => {
        shell.handlers.get("slime-open-route")?.({ route: "//host" });
      });
      await act(async () => {
        shell.handlers.get("slime-open-route")?.({ route: "javascript:alert(1)" });
      });
      expect(routerCalls.calls).toEqual([]);
      expect(routeNames()).toEqual(["h/[serverId]", "index"]);
    } finally {
      routerCalls.restore();
    }
  });

  it("hands the route queued for this window while it loaded, without any event", async () => {
    const shell = stubShell();
    shell.readyQueue.push("/schedules");
    const routerCalls = captureRouterNavigation();
    try {
      act(() => {
        root.render(
          <App>
            <SlimeOpenRouteListener />
          </App>,
        );
      });
      await settle();

      expect(routerCalls.calls).toEqual(["/schedules"]);
      expect(shell.readyQueue).toEqual([]);
    } finally {
      routerCalls.restore();
    }
  });

  it("retries until the shell is reachable, and answers from then on", async () => {
    const shell = stubShell();
    shell.failOnce = true;
    const routerCalls = captureRouterNavigation();
    try {
      act(() => {
        root.render(
          <App>
            <SlimeOpenRouteListener />
          </App>,
        );
      });
      // The first attempt failed: nothing listens yet.
      expect(shell.handlers.has("slime-open-route")).toBe(false);
      // The retry connects after its second, and the window answers from then on.
      await settle(1_200);
      expect(shell.handlers.has("slime-open-route")).toBe(true);
      await act(async () => {
        shell.handlers.get("slime-open-route")?.({ route: "/schedules" });
      });
      expect(routerCalls.calls).toEqual(["/schedules"]);
    } finally {
      routerCalls.restore();
    }
  });

  it("navigates nothing while the shell never becomes reachable", async () => {
    vi.stubGlobal("paseoDesktop", {
      slime: { routeReady: async () => null },
      events: {
        on: async () => {
          throw new Error("the shell is gone");
        },
      },
    });
    const routerCalls = captureRouterNavigation();
    try {
      act(() => {
        root.render(
          <App>
            <SlimeOpenRouteListener />
          </App>,
        );
      });
      await settle(1_200);
      expect(routerCalls.calls).toEqual([]);
      expect(routeNames()).toEqual(["h/[serverId]", "index"]);
    } finally {
      routerCalls.restore();
    }
  });
});
