import { useEffect } from "react";
import { router, type Href } from "expo-router";
import { slimeOpenRouteOf } from "@getpaseo/protocol/slime/open-route";
import { getDesktopHost } from "@/desktop/host";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { useStableEvent } from "@/hooks/use-stable-event";
import { navigateToHostWorkspaceRoute } from "@/navigation/workspace-route-navigation";
import { parseHostWorkspaceRouteFromPathname } from "@/utils/host-routes";

/** The desktop event that carries `{ route }` from the quick view of the floating Slime. */
export const SLIME_OPEN_ROUTE_EVENT = "slime-open-route";

/** The route carried by the event, under the one rule of both sides; null when it is not one. */
export function slimeOpenRoutePayloadOf(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  return slimeOpenRouteOf((payload as { route?: unknown }).route);
}

/**
 * Navigates this window to a route the quick view of the floating Slime opened. A host workspace
 * keeps its stack invariants through the workspace dispatcher, the way an internal navigation to
 * a workspace does; the other routes of the quick view (the schedules, the New workspace flow)
 * navigate as a deep link does.
 */
function navigateQuickViewRoute(route: string): void {
  if (parseHostWorkspaceRouteFromPathname(route) !== null) {
    navigateToHostWorkspaceRoute(route);
    return;
  }
  router.navigate(route as Href);
}

/**
 * The main window that takes a route from the quick view of the floating Slime: the quick view
 * stays on the surface of the floating window, and this window navigates itself, keeping its
 * state. The main process sends the event to one window only, so the floating window never
 * navigates itself through it. The listener connects the way the listener of a deep link does:
 * it retries while the shell is not reachable yet, and its handshake hands back the route that
 * was queued for this window while it was still loading, so a route is never lost to a window
 * that came up a moment too late.
 */
export function SlimeOpenRouteListener() {
  const openRoute = useStableEvent((payload: unknown) => {
    const route = slimeOpenRoutePayloadOf(payload);
    if (route !== null) {
      navigateQuickViewRoute(route);
    }
  });

  useEffect(() => {
    const host = getDesktopHost();
    if (typeof host?.events?.on !== "function") {
      return;
    }
    // COMPAT(slimeWindow): an older shell carries no handshake, and the events alone still
    // deliver to a window that was already up.
    const ready = typeof host.slime?.routeReady === "function" ? host.slime.routeReady : null;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = async () => {
      let dispose: (() => void) | null = null;
      try {
        dispose = await listenToDesktopEvent(SLIME_OPEN_ROUTE_EVENT, openRoute);
        if (disposed) {
          dispose();
          return;
        }
        unlisten = dispose;
        if (ready !== null) {
          const pending = await ready();
          if (!disposed && pending !== null) {
            navigateQuickViewRoute(pending);
          }
        }
      } catch {
        dispose?.();
        if (unlisten === dispose) {
          unlisten = null;
        }
        if (!disposed) {
          retryTimer = setTimeout(() => void connect(), 1_000);
        }
      }
    };

    void connect();

    return () => {
      disposed = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
      unlisten?.();
    };
  }, [openRoute]);

  return null;
}
