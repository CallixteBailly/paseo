import { useEffect } from "react";
import { slimeEar } from "./ear";

/**
 * Starts and stops the ear of the wake word in the window that owns it, as its reasons stand: the
 * switch of the wake word, a host connected, and the window the ear belongs to. The ear gives way
 * by itself to a dictation elsewhere and comes back when the way frees; a microphone that was
 * refused stops it, and the next change of these reasons tries again.
 */
export interface SlimeEarMount {
  /** Whether this window owns the ear: the surface of the companion, or the voice window when no companion is shown. */
  owns: boolean;
  /** The switch of the wake word. */
  enabled: boolean;
  /** The host the ear listens for; undefined while none is connected. */
  serverId: string | undefined;
}

/**
 * Whether this window owns the ear: the surface of the companion; else the window that carries
 * the voice, when no companion is shown (the main windows draw their Slime then, and one of them
 * speaks). Pure: the widget feeds it what it knows, and one window at most answers true.
 */
export function slimeEarOwnerOf(input: {
  surface: boolean;
  isSurfaceRoute: boolean;
  floatingShown: boolean;
  isVoiceWindow: boolean;
}): boolean {
  if (input.surface) {
    return true;
  }
  return !input.isSurfaceRoute && !input.floatingShown && input.isVoiceWindow;
}

export function useSlimeEar({ owns, enabled, serverId }: SlimeEarMount): void {
  useEffect(() => {
    if (!owns || !enabled || serverId === undefined) {
      return;
    }
    const ear = slimeEar();
    ear.controller.startEar({ serverId });
    return () => ear.controller.stopEar();
  }, [owns, enabled, serverId]);
}
