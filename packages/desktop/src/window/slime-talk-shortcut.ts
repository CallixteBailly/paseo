/**
 * The shortcut of the whole machine: while the companion is shown, the combination talks to the
 * Slime from any application. The registration lives only while the companion is shown, and it
 * is released on its hide and on the quit of the app, so nothing of ours is left registered,
 * whether the combination was ours to take or another application held it already.
 */

/**
 * The combination the shortcut registers, as Electron names it, per platform: `Alt+Space` opens
 * the system menu on Windows, so the other platforms take `Ctrl+Shift+Space`. On macOS Electron
 * maps Alt to the key Apple keyboards print Option, which is how the preload words it; the test
 * of this module ties the two sources together.
 */
export function slimeTalkAcceleratorOf(platform: NodeJS.Platform): string {
  return platform === "darwin" ? "Alt+Space" : "Ctrl+Shift+Space";
}

/** The event the companion renderer receives when the shortcut fires: a toggle of the talk. */
export const SLIME_TALK_EVENT = "paseo:event:slime-talk";

/** The subset of Electron's `globalShortcut` the talk shortcut needs. */
export interface SlimeGlobalShortcut {
  /** Answers false when another application holds the combination. */
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface SlimeTalkShortcutDeps {
  globalShortcut: SlimeGlobalShortcut;
  /** The combination this shortcut registers and releases, per platform. */
  accelerator: string;
  /** Sends the toggle to the companion window's renderer. */
  sendTalkToggle: () => void;
}

export interface SlimeTalkShortcut {
  /** Follows the companion: registered while it is shown, released when it is hidden. */
  companionVisibilityChanged(visible: boolean): void;
  /** Releases the registration for good: the quit of the application. */
  release(): void;
  /** Whether the combination is registered right now. */
  isRegistered(): boolean;
}

export function createSlimeTalkShortcut(deps: SlimeTalkShortcutDeps): SlimeTalkShortcut {
  let registered = false;
  return {
    companionVisibilityChanged(visible) {
      if (visible) {
        if (registered) {
          return;
        }
        // A combination another application holds answers false: nothing is left registered,
        // and the next show of the companion asks again.
        registered = deps.globalShortcut.register(deps.accelerator, () => {
          deps.sendTalkToggle();
        });
        return;
      }
      if (registered) {
        deps.globalShortcut.unregister(deps.accelerator);
        registered = false;
      }
    },
    release() {
      if (registered) {
        deps.globalShortcut.unregister(deps.accelerator);
        registered = false;
      }
    },
    isRegistered: () => registered,
  };
}
