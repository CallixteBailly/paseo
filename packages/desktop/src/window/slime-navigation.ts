import { ipcMain } from "electron";
import { slimeOpenRouteOf } from "@getpaseo/protocol/slime/open-route";
import { InternalNavigationInbox } from "../agent-navigation.js";
import {
  SLIME_OPEN_ROUTE_EVENT,
  announceSlimeVoiceWindow,
  pickSlimeVoiceWindowId,
  sendSlimeRouteToMainWindow,
  type SlimeRouteTarget,
} from "./slime-window.js";

/**
 * The routes the quick view of the floating Slime opens in a main window: one handler for the
 * command of the quick view, the handshake of a renderer that was still loading, and the voice
 * of the Slime. The registry of windows, the window the route and the voice prefer, and the way
 * a main window opens when none exists, are the caller's: main.ts answers them with its own
 * registry, and the tests with their fakes.
 */

/**
 * The main window a route and the voice of the Slime prefer: the focused one, else the one the
 * owner worked in last, else null and the first window of the registry takes it. The memory of
 * the window worked in last is the caller's registry read through `getWindows`, so a window
 * that closed is never remembered.
 */
export function createSlimePreferredWindow(
  getWindows: () => readonly { webContentsId: number }[],
): {
  /** The focused window when there is one, else the one remembered, else null. */
  preferred(focusedWebContentsId: number | null): number | null;
  /** A main window took the focus: it becomes the one worked in last. */
  focused(webContentsId: number): void;
  /** A main window closed: the memory falls to nothing when it was the one remembered. */
  closed(webContentsId: number): void;
} {
  let lastFocusedWebContentsId: number | null = null;
  return {
    preferred(focusedWebContentsId) {
      if (focusedWebContentsId !== null) {
        lastFocusedWebContentsId = focusedWebContentsId;
        return focusedWebContentsId;
      }
      const remembered = lastFocusedWebContentsId;
      if (remembered !== null && getWindows().some((win) => win.webContentsId === remembered)) {
        return remembered;
      }
      lastFocusedWebContentsId = null;
      return null;
    },
    focused(webContentsId) {
      lastFocusedWebContentsId = webContentsId;
    },
    closed(webContentsId) {
      if (lastFocusedWebContentsId === webContentsId) {
        lastFocusedWebContentsId = null;
      }
    },
  };
}

export interface SlimeRouteNavigatorDeps {
  /** The main windows, in the order they were opened. */
  windows: () => readonly SlimeRouteTarget[];
  /**
   * The webContents id the route and the voice prefer: the focused main window, else the one
   * the owner worked in last, else null and the first window takes it.
   */
  preferredWebContentsId: () => number | null;
  /** Opens a main window on a validated route when no usable one exists. */
  openMainWindowOnRoute: (route: string) => Promise<void>;
}

interface SlimeRouteIpc {
  handle(
    channel: string,
    listener: (event: { sender: { id: number } }, ...args: unknown[]) => unknown,
  ): void;
}

export class SlimeRouteNavigator {
  private readonly deps: SlimeRouteNavigatorDeps;
  /**
   * A route queued for a main window whose renderer is still loading: the handshake of the
   * renderer hands it over, the way a deep link waits for the window it belongs to.
   */
  private readonly inbox = new InternalNavigationInbox<string>();
  /** The primary window one command without a main window is opening, or null. */
  private creation: Promise<void> | null = null;

  public constructor(deps: SlimeRouteNavigatorDeps) {
    this.deps = deps;
  }

  /**
   * A command of the quick view: the route opens in a main window, raised and navigating
   * itself, never a loadURL. Answers whether a main window took it: a route the rule refuses
   * touches no window at all, and a window that fails to open twice is a failure the main
   * process has logged.
   */
  public async navigate(input: unknown): Promise<boolean> {
    const route = slimeOpenRouteOf(input);
    if (route === null) {
      return false;
    }
    const outcome = this.deliver(route);
    if (outcome.kind !== "no-main-window") {
      return outcome.kind === "delivered";
    }
    // No main window can take it: a new one opens on the route. Two commands at once open one
    // window, and the route that arrived while it was opening lands in it.
    try {
      await this.openOnRoute(route);
    } catch {
      return false;
    }
    return true;
  }

  /**
   * The handshake of a main window's renderer: it is up, and the route queued for it while it
   * loaded, if any, is handed back for it to navigate itself.
   */
  public ready(webContentsId: number): string | null {
    return this.inbox.windowReady(webContentsId);
  }

  /** A main frame navigation started in a main window: it is loading again, its routes wait. */
  public windowLoading(webContentsId: number): void {
    this.inbox.windowLoading(webContentsId);
  }

  public windowClosed(webContentsId: number): void {
    this.inbox.removeWindow(webContentsId);
  }

  /**
   * Tells every main window whether it carries the voice of the Slime: the one that does speaks,
   * the others stand down.
   */
  public announceVoice(): void {
    announceSlimeVoiceWindow({
      windows: this.deps.windows(),
      preferredWebContentsId: this.deps.preferredWebContentsId(),
    });
  }

  /** Whether the window with this webContents id carries the voice of the Slime. */
  public carriesVoice(webContentsId: number): boolean {
    return (
      webContentsId ===
      pickSlimeVoiceWindowId({
        windows: this.deps.windows(),
        preferredWebContentsId: this.deps.preferredWebContentsId(),
      })
    );
  }

  private deliver(route: string): ReturnType<typeof sendSlimeRouteToMainWindow> {
    return sendSlimeRouteToMainWindow({
      windows: this.deps.windows(),
      preferredWebContentsId: this.deps.preferredWebContentsId(),
      route,
      deliver: (target, deliverable) => {
        // A renderer still loading takes its route at the handshake instead, so nothing sent
        // now would be dropped. Two routes queued while it loads: the last wins, the newest
        // command of the owner is the one it wants.
        const ready = this.inbox.deliverOrQueue(target.webContentsId, deliverable);
        if (ready !== null) {
          target.webContents.send(SLIME_OPEN_ROUTE_EVENT, { route: ready });
        }
      },
    });
  }

  /**
   * Opens a main window on the route for the command that calls, once more in turn when a
   * creation failed under it (`openingInTurn`): a second failure is the failure of this command,
   * since a creation retried without end would open a window that never comes up without end.
   */
  private async openOnRoute(route: string, openingInTurn = false): Promise<void> {
    if (this.creation === null) {
      const creation = this.deps.openMainWindowOnRoute(route).finally(() => {
        this.creation = null;
      });
      this.creation = creation;
      try {
        await creation;
        return;
      } catch (error) {
        if (openingInTurn) {
          throw error;
        }
        // The window never opened and none was left registered: this route opens one in turn,
        // through the guard, so two commands that waited on the failed creation open one window.
      }
      await this.openOnRoute(route, true);
      return;
    }
    // Another command is already opening the window: wait for it, then this route takes the
    // delivery against the registry the new window joined. A window that failed to open leaves
    // none registered: the delivery below decides, and this route opens one in turn when no
    // window can take it.
    try {
      await this.creation;
    } catch {
      // The creation the other command waited on failed: fall through to the delivery.
    }
    if (this.deliver(route).kind === "delivered") {
      return;
    }
    await this.openOnRoute(route, openingInTurn);
  }
}

/**
 * The channels of the quick view of the floating Slime: the command that opens a route in a
 * main window, the handshake of its renderer, and the voice of the Slime, which is announced
 * before it is answered so a window that asks cannot keep a stale fact.
 */
export function registerSlimeRouteIpc(options: {
  navigator: SlimeRouteNavigator;
  ipc?: SlimeRouteIpc;
}): void {
  const ipc = options.ipc ?? ipcMain;
  ipc.handle("paseo:slime:navigate-main-window", (_event, route: unknown) =>
    options.navigator.navigate(route),
  );
  ipc.handle("paseo:slime:route-ready", (event) => options.navigator.ready(event.sender.id));
  ipc.handle("paseo:slime:voice", (event) => {
    options.navigator.announceVoice();
    return options.navigator.carriesVoice(event.sender.id);
  });
}
