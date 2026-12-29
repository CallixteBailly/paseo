import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { APP_SETTINGS_KEY } from "@/hooks/use-settings/keys";
import { APP_SETTINGS_QUERY_KEY } from "@/hooks/use-settings/storage";

/**
 * Keeps the settings of the app fresh in a window that never saves them: the window of the surface
 * of the floating Slime reads them once per window (the cache is never invalidated there and the
 * window is hidden, not destroyed), so a change of avatar saved in a main window would never reach
 * it. The storage event of the browser announces the change of their key in every other window;
 * without one (no save yet, or a platform that keeps the event back) a slow read opens the window
 * again. Mounted on the surface only: a main window owns the save, and its cache is already up to
 * date.
 */

/** How often the surface reads the settings again when no storage event comes. */
export const SURFACE_SETTINGS_REFETCH_MS = 15_000;

export function useSurfaceSettingsSync(
  active: boolean,
  refetchMs: number = SURFACE_SETTINGS_REFETCH_MS,
): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!active) return;
    const invalidate = (): void => {
      void queryClient
        .invalidateQueries({ queryKey: APP_SETTINGS_QUERY_KEY })
        .catch(() => undefined);
    };
    const onStorage = (event: StorageEvent): void => {
      // A cleared storage announces a null key: read the settings again as well.
      if (event.key === APP_SETTINGS_KEY || event.key === null) invalidate();
    };
    window.addEventListener("storage", onStorage);
    const timer = window.setInterval(invalidate, refetchMs);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.clearInterval(timer);
    };
  }, [active, queryClient, refetchMs]);
}
