import { useEffect } from "react";
import { router, type Href } from "expo-router";
import { getDesktopHost } from "@/desktop/host";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { useStableEvent } from "@/hooks/use-stable-event";
import { navigateToHostWorkspaceRoute } from "@/navigation/workspace-route-navigation";
import { parseHostWorkspaceRouteFromPathname } from "@/utils/host-routes";

/** The desktop event that carries `{ route }` from the quick view of the floating Slime. */
export const SLIME_OPEN_ROUTE_EVENT = "slime-open-route";

/** The route carried by the event; null when the payload is not one. */
export function slimeOpenRouteOf(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const route = (payload as { route?: unknown }).route;
  if (typeof route !== "string") {
    return null;
  }
  const trimmed = route.trim();
  return trimmed.length > 1 && trimmed.startsWith("/") && trimmed === route ? trimmed : null;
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
 * navigates itself through it.
 */
export function SlimeOpenRouteListener() {
  const openRoute = useStableEvent((payload: unknown) => {
    const route = slimeOpenRouteOf(payload);
    if (route !== null) {
      navigateQuickViewRoute(route);
    }
  });

  useEffect(() => {
    const host = getDesktopHost();
    if (typeof host?.events?.on !== "function") {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenToDesktopEvent(SLIME_OPEN_ROUTE_EVENT, openRoute)
      .then((dispose) => {
        if (disposed) {
          dispose();
          return null;
        }
        unlisten = dispose;
        return unlisten;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openRoute]);

  return null;
}
