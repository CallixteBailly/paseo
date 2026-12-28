import { useEffect, useState } from "react";

import { type DesktopHostBridge, getDesktopHost } from "@/desktop/host";

/** The desktop event that carries `{ visible }` when the floating Slime shows or hides. */
export const SLIME_VISIBILITY_EVENT = "slime-visibility";

/** The state carried by the visibility event; null when the payload is not one. */
export function slimeVisibilityOf(payload: unknown): boolean | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const visible = (payload as { visible?: unknown }).visible;
  return typeof visible === "boolean" ? visible : null;
}

/** Whether the floating Slime window is shown; false without a shell or when the bridge fails. */
// COMPAT(slimeWindow): added in v0.23.0, remove gate after 2027-12-28.
export async function readFloatingSlimeVisible(host: DesktopHostBridge | null): Promise<boolean> {
  const read = host?.slime?.get;
  if (typeof read !== "function") {
    return false;
  }
  try {
    return (await read()).visible === true;
  } catch {
    return false;
  }
}

/**
 * True while the floating Slime window of the desktop is shown, so the Slime a main window
 * draws can stand down and one Slime is on screen. False everywhere else: no shell, an older
 * shell, a native platform.
 */
export function useFloatingSlimeVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const host = getDesktopHost();
    if (!host) {
      return;
    }
    let current = true;
    void (async () => {
      const shown = await readFloatingSlimeVisible(host);
      if (current) {
        setVisible(shown);
      }
    })();
    const listen = host.events?.on;
    const subscription =
      typeof listen === "function"
        ? listen(SLIME_VISIBILITY_EVENT, (payload: unknown) => {
            const shown = slimeVisibilityOf(payload);
            if (current && shown !== null) {
              setVisible(shown);
            }
          })
        : undefined;
    return () => {
      current = false;
      void Promise.resolve(subscription)
        .then((unlisten) => unlisten?.())
        .catch(() => undefined);
    };
  }, []);
  return visible;
}
