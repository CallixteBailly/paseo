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

/**
 * Whether the floating Slime window is shown; false without a shell or when the bridge fails.
 * The gate keeps the date of what the handover builds on: the routes it carries can hold
 * `?open=`, which the shell and the app only agree on while COMPAT(workspace-open-url) lives
 * (remove after 2027-01-22).
 */
// COMPAT(slimeWindow): added in v0.23.0, remove gate after 2027-01-22.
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

/** The desktop event that carries `{ isVoice }` when the voice window of the Slime changes. */
export const SLIME_VOICE_EVENT = "slime-voice";

/** The voice carried by the event; null when the payload is not one. */
export function slimeVoiceOf(payload: unknown): boolean | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const isVoice = (payload as { isVoice?: unknown }).isVoice;
  return typeof isVoice === "boolean" ? isVoice : null;
}

/**
 * Whether this window carries the voice of the Slime; null without a shell, under an older
 * shell, or when the bridge fails, so the caller keeps the behaviour it had.
 */
export async function readSlimeVoiceWindow(
  host: DesktopHostBridge | null,
): Promise<boolean | null> {
  const read = host?.slime?.voice;
  if (typeof read !== "function") {
    return null;
  }
  try {
    return (await read()) === true;
  } catch {
    return null;
  }
}

/**
 * True while this renderer carries the voice of the Slime: the spoken shortcuts and the replies
 * it reads aloud. Two main windows both mount the Slime, and the main process picks the window
 * that speaks (the one the owner works in, else the first). True everywhere else: no shell, an
 * older shell (COMPAT(slimeWindow)), a native platform, so nothing changes where one window
 * only listens.
 */
export function useIsSlimeVoiceWindow(): boolean {
  const [isVoice, setIsVoice] = useState(true);
  useEffect(() => {
    const host = getDesktopHost();
    if (!host) {
      return;
    }
    let current = true;
    void (async () => {
      const voice = await readSlimeVoiceWindow(host);
      if (current && voice !== null) {
        setIsVoice(voice);
      }
    })();
    const listen = host.events?.on;
    const subscription =
      typeof listen === "function"
        ? listen(SLIME_VOICE_EVENT, (payload: unknown) => {
            const voice = slimeVoiceOf(payload);
            if (current && voice !== null) {
              setIsVoice(voice);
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
  return isVoice;
}
