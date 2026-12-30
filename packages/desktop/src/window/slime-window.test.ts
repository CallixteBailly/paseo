import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BrowserWindowConstructorOptions, Rectangle, WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SLIME_WINDOW_STATE_FILENAME,
  type SlimeDisplay,
  type SlimeScreen,
  type SlimeWindowBoundsStore,
  type SlimeWindowInstance,
  type SlimeWindowManager,
  SLIME_WINDOW_ROUTE,
  SLIME_VISIBILITY_EVENT,
  type SlimeWindowNavigationSurface,
  SLIME_OPEN_ROUTE_EVENT,
  SLIME_VOICE_EVENT,
  announceSlimeVisibility,
  announceSlimeVoiceWindow,
  closeSlimeAfterLastMainWindowClosed,
  createSlimeWindowBoundsStore,
  createSlimeWindowManager,
  installSlimeWindowNavigationGuards,
  pickSlimeVoiceWindowId,
  registerSlimeIpc,
  sendSlimeRouteToMainWindow,
  shouldCloseSlimeAfterLastMainWindowClosed,
} from "./slime-window";
import {
  SLIME_DRAWER_MAX_HEIGHT,
  SLIME_DRAWER_MIN_HEIGHT,
  SLIME_DRAWER_WIDTH,
  SLIME_FIGURE_SIZE,
  SLIME_WINDOW_HEIGHT,
  SLIME_WINDOW_SIZE,
  SLIME_WINDOW_WIDTH,
  slimeDefaultFigurePosition,
  slimeFigureOfWindowBounds,
} from "./slime-window-position";

const PRIMARY: SlimeDisplay = { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
const SECONDARY_RIGHT: SlimeDisplay = {
  id: 2,
  workArea: { x: 1920, y: 0, width: 1440, height: 900 },
};

/** Where the figure sits on a fresh home: the bottom right of the primary display, 24 from its edges. */
function defaultFigure(): { x: number; y: number } {
  return slimeDefaultFigurePosition(PRIMARY.workArea);
}

/** The bounds the closed window takes around the default figure place. */
function defaultWindowBounds(): Rectangle {
  return {
    x: defaultFigure().x - (SLIME_WINDOW_WIDTH - 8 - SLIME_FIGURE_SIZE),
    y: defaultFigure().y - (SLIME_WINDOW_HEIGHT - 8 - SLIME_FIGURE_SIZE),
    width: SLIME_WINDOW_WIDTH,
    height: SLIME_WINDOW_HEIGHT,
  };
}

class FakeSlimeWindow implements SlimeWindowInstance {
  public readonly loadedUrls: string[] = [];
  public readonly bounds: Rectangle;
  public visible = false;
  public destroyed = false;
  public loadFailure: Error | null = null;
  public allWorkspaces = false;
  public closable = true;
  public readonly ignoreMouseCalls: boolean[] = [];
  public readonly sent: Array<{ channel: string; payload: unknown }> = [];
  public readonly webContents = {
    isDestroyed: () => this.destroyed,
    send: (channel: string, payload: unknown) => {
      this.sent.push({ channel, payload });
    },
  } as unknown as WebContents;
  private readonly listeners = new Map<string, Array<() => void>>();

  public constructor(public readonly options: BrowserWindowConstructorOptions) {
    this.bounds = {
      x: options.x ?? 0,
      y: options.y ?? 0,
      width: options.width ?? SLIME_WINDOW_SIZE.width,
      height: options.height ?? SLIME_WINDOW_SIZE.height,
    };
    this.closable = options.closable !== false;
  }

  public setVisibleOnAllWorkspaces(visible: boolean): void {
    this.allWorkspaces = visible;
  }

  public setIgnoreMouseEvents(ignore: boolean, _options?: { forward?: boolean }): void {
    this.ignoreMouseCalls.push(ignore);
  }

  public isClosable(): boolean {
    return this.closable;
  }

  public setClosable(closable: boolean): void {
    this.closable = closable;
  }

  public on(event: string, listener: () => void): unknown {
    this.addListener(event, listener);
    return this;
  }

  public once(event: string, listener: () => void): unknown {
    const wrapped = (): void => {
      const remaining = (this.listeners.get(event) ?? []).filter((entry) => entry !== wrapped);
      this.listeners.set(event, remaining);
      listener();
    };
    this.addListener(event, wrapped);
    return this;
  }

  public show(): void {
    this.visible = true;
  }

  public showInactive(): void {
    this.visible = true;
  }

  public hide(): void {
    this.visible = false;
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public getBounds(): Rectangle {
    return { ...this.bounds };
  }

  public setBounds(next: Rectangle): void {
    Object.assign(this.bounds, next);
  }

  public async loadURL(url: string): Promise<void> {
    if (this.loadFailure) {
      throw this.loadFailure;
    }
    this.loadedUrls.push(url);
  }

  public destroy(): void {
    // Electron's destroy() emits no close or closed event.
    this.destroyed = true;
  }

  public close(): void {
    this.emit("close");
    this.destroyed = true;
    this.emit("closed");
  }

  public emit(event: string): void {
    for (const listener of Array.from(this.listeners.get(event) ?? [])) {
      listener();
    }
  }

  private addListener(event: string, listener: () => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
}

class FakeWindowFactory {
  public readonly created: FakeSlimeWindow[] = [];

  public loadFailure: Error | null = null;

  public createWindow = (options: BrowserWindowConstructorOptions): SlimeWindowInstance => {
    const win = new FakeSlimeWindow(options);
    win.loadFailure = this.loadFailure;
    this.created.push(win);
    return win;
  };
}

class FakeScreen implements SlimeScreen {
  private readonly listeners = new Map<string, Array<() => void>>();

  public constructor(public displays: SlimeDisplay[]) {}

  public getPrimaryDisplay(): SlimeDisplay {
    return this.displays[0];
  }

  public getAllDisplays(): SlimeDisplay[] {
    return [...this.displays];
  }

  public on(event: string, listener: () => void): unknown {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  public removeDisplay(id: number): void {
    this.displays = this.displays.filter((display) => display.id !== id);
  }

  public emitDisplayRemoved(): void {
    for (const listener of Array.from(this.listeners.get("display-removed") ?? [])) {
      listener();
    }
  }
}

class FakeBoundsStore implements SlimeWindowBoundsStore {
  public readonly saves: Array<{ x: number; y: number }> = [];

  public constructor(public saved: { x: number; y: number } | null = null) {}

  public async load(): Promise<{ x: number; y: number } | null> {
    return this.saved;
  }

  public async save(bounds: { x: number; y: number }): Promise<void> {
    this.saves.push(bounds);
    this.saved = bounds;
  }
}

interface Harness {
  readonly factory: FakeWindowFactory;
  readonly screen: FakeScreen;
  readonly boundsStore: FakeBoundsStore;
  readonly manager: SlimeWindowManager;
}

function createHarness(saved: { x: number; y: number } | null = null): Harness {
  const factory = new FakeWindowFactory();
  const screen = new FakeScreen([PRIMARY, SECONDARY_RIGHT]);
  const boundsStore = new FakeBoundsStore(saved);
  const manager = createSlimeWindowManager({
    createWindow: factory.createWindow,
    screen,
    boundsStore,
    resolveAppUrl: (route: string) => `paseo://app${route}`,
  });
  return { factory, screen, boundsStore, manager };
}

class FakeIpcRegistry {
  private readonly handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

  public handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void {
    this.handlers.set(channel, listener);
  }

  /** Calls the registered handler like ipcRenderer.invoke would. */
  public async call(channel: string, ...args: unknown[]): Promise<unknown> {
    const handler = this.handlers.get(channel);
    if (!handler) {
      throw new Error(`channel ${channel} is not registered`);
    }
    return await handler(null, ...args);
  }
}

/** A window surface that records the navigation guards the installer registers. */
class GuardSurface {
  private readonly handlers = new Map<string, unknown>();
  private windowOpenHandler: ((details: { url: string }) => unknown) | null = null;

  public readonly surface: SlimeWindowNavigationSurface = {
    webContents: {
      // The never params satisfy both on overloads of the surface interface.
      on: (event: never, listener: never) => {
        this.handlers.set(event, listener);
        return undefined;
      },
      setWindowOpenHandler: (handler) => {
        this.windowOpenHandler = handler;
      },
    },
  };

  public willNavigate(): (event: { preventDefault(): void }, url: string) => void {
    return this.handler("will-navigate") as (
      event: { preventDefault(): void },
      url: string,
    ) => void;
  }

  public frameNavigate(): (event: {
    isMainFrame: boolean;
    preventDefault(): void;
    url: string;
  }) => void {
    return this.handler("will-frame-navigate") as (event: {
      isMainFrame: boolean;
      preventDefault(): void;
      url: string;
    }) => void;
  }

  public windowOpen(): (details: { url: string }) => unknown {
    if (!this.windowOpenHandler) {
      throw new Error("the window-open guard is not registered");
    }
    return this.windowOpenHandler;
  }

  private handler(channel: string): unknown {
    const handler = this.handlers.get(channel);
    if (!handler) {
      throw new Error(`the ${channel} guard is not registered`);
    }
    return handler;
  }
}

describe("createSlimeWindowManager", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates a frameless, transparent, always-on-top window without shadow or task bar entry", async () => {
    const { factory, manager } = createHarness();

    await manager.show();

    const win = factory.created[0];
    expect(win?.options).toMatchObject({
      width: SLIME_WINDOW_WIDTH,
      height: SLIME_WINDOW_HEIGHT,
      frame: false,
      transparent: true,
      // Nothing behind the page: only what it draws stands on the desk.
      backgroundColor: "#00000000",
      alwaysOnTop: true,
      hasShadow: false,
      skipTaskbar: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      closable: false,
      show: false,
    });
    // On every space and over a full screen, as a companion is.
    expect(win?.allWorkspaces).toBe(true);
  });

  it("keeps one window at most across repeated shows", async () => {
    const { factory, manager } = createHarness();

    await Promise.all([manager.show(), manager.show()]);
    await manager.hide();
    await manager.show();

    expect(factory.created).toHaveLength(1);
  });

  it("shows a hidden window, hides it, and toggle alternates", async () => {
    const { factory, manager } = createHarness();

    await manager.show();
    expect(manager.get().visible).toBe(true);
    // The window shows only once its content is ready.
    factory.created[0]?.emit("ready-to-show");
    expect(factory.created[0]?.visible).toBe(true);

    manager.hide();
    expect(manager.get().visible).toBe(false);
    expect(factory.created[0]?.visible).toBe(false);

    await manager.toggle();
    expect(manager.get().visible).toBe(true);

    await manager.toggle();
    expect(manager.get().visible).toBe(false);
  });

  it("clamps the position at launch", async () => {
    const offEveryDisplay = createHarness({ x: 5000, y: 5000 });
    await offEveryDisplay.manager.show();
    expect(offEveryDisplay.factory.created[0]?.options.x).toBe(defaultWindowBounds().x);
    expect(offEveryDisplay.factory.created[0]?.options.y).toBe(defaultWindowBounds().y);

    const onSecondary = createHarness({ x: 2100, y: 200 });
    await onSecondary.manager.show();
    expect(onSecondary.factory.created[0]?.options.x).toBe(2100 - 100);
    expect(onSecondary.factory.created[0]?.options.y).toBe(200 - 108);
  });

  it("saves the square of the figure when the window moves", async () => {
    vi.useFakeTimers();
    const { factory, boundsStore, manager } = createHarness();

    await manager.show();
    const win = factory.created[0];
    win?.emit("move");
    win?.emit("move");
    await vi.advanceTimersByTimeAsync(10);
    expect(boundsStore.saves).toHaveLength(0);

    win?.setBounds({ x: 300, y: 400, width: SLIME_WINDOW_WIDTH, height: SLIME_WINDOW_HEIGHT });
    win?.emit("move");
    win?.setBounds({ x: 320, y: 420, width: SLIME_WINDOW_WIDTH, height: SLIME_WINDOW_HEIGHT });
    win?.emit("move");
    await vi.advanceTimersByTimeAsync(1000);

    expect(boundsStore.saves).toEqual([{ x: 420, y: 528 }]);
  });

  it("brings the window back on a visible display when one goes away", async () => {
    const { factory, screen, boundsStore, manager } = createHarness({ x: 2100, y: 200 });

    await manager.show();
    const win = factory.created[0];
    expect(win?.getBounds().x).toBe(2000);

    screen.removeDisplay(SECONDARY_RIGHT.id);
    screen.emitDisplayRemoved();

    expect(win?.getBounds().x).toBe(defaultWindowBounds().x);
    expect(win?.getBounds().y).toBe(defaultWindowBounds().y);
    expect(boundsStore.saved).toEqual(defaultFigure());
  });

  it("loads the surface of the Slime", async () => {
    const { factory, manager } = createHarness();

    await manager.show();

    expect(factory.created[0]?.loadedUrls).toEqual(["paseo://app/slime?surface=slime"]);
    expect(SLIME_WINDOW_ROUTE).toBe("/slime?surface=slime");
  });

  it("answers the state of the window from the get command", async () => {
    const { manager } = createHarness();
    const ipc = new FakeIpcRegistry();
    registerSlimeIpc({ manager, ipc });

    expect(await ipc.call("paseo:slime:get")).toEqual({ visible: false, bounds: null });

    await manager.show();
    const state = (await ipc.call("paseo:slime:get")) as {
      visible: boolean;
      bounds: { x: number; y: number } | null;
    };
    expect(state.visible).toBe(true);
    expect(state.bounds).toEqual({ x: defaultWindowBounds().x, y: defaultWindowBounds().y });
  });

  it("alternates the window from the toggle command", async () => {
    const { manager } = createHarness();
    const ipc = new FakeIpcRegistry();
    registerSlimeIpc({ manager, ipc });

    const shown = (await ipc.call("paseo:slime:toggle")) as { visible: boolean };
    const hidden = (await ipc.call("paseo:slime:toggle")) as { visible: boolean };

    expect(shown.visible).toBe(true);
    expect(hidden.visible).toBe(false);
  });

  it("the menu is rebuilt when the Slime is shown or hidden", async () => {
    const rebuilds: boolean[] = [];
    const factory = new FakeWindowFactory();
    const manager = createSlimeWindowManager({
      createWindow: factory.createWindow,
      screen: new FakeScreen([PRIMARY]),
      boundsStore: new FakeBoundsStore(),
      resolveAppUrl: (route: string) => `paseo://app${route}`,
      onVisibilityChanged: (visible: boolean) => {
        rebuilds.push(visible);
      },
    });

    await manager.show();
    manager.hide();
    await manager.toggle();
    await manager.toggle();
    manager.close();

    expect(rebuilds).toEqual([true, false, true, false]);
    expect(factory.created[0]?.destroyed).toBe(true);
  });

  it("the Slime is announced on screen once its window is shown, and gone once it is hidden", async () => {
    const presence: boolean[] = [];
    const factory = new FakeWindowFactory();
    const manager = createSlimeWindowManager({
      createWindow: factory.createWindow,
      screen: new FakeScreen([PRIMARY]),
      boundsStore: new FakeBoundsStore(),
      resolveAppUrl: (route: string) => `paseo://app${route}`,
      onPresenceChanged: (onScreen: boolean) => {
        presence.push(onScreen);
      },
    });

    // The first show builds the window: asked for, not on screen while it loads.
    await manager.show();
    expect(manager.get().visible).toBe(true);
    expect(factory.created[0]?.isVisible()).toBe(false);
    expect(presence).toEqual([]);

    factory.created[0]?.emit("ready-to-show");
    expect(factory.created[0]?.isVisible()).toBe(true);
    expect(presence).toEqual([true]);

    manager.hide();
    expect(factory.created[0]?.isVisible()).toBe(false);
    expect(presence).toEqual([true, false]);

    // A window that is ready is shown by the show itself.
    await manager.show();
    expect(factory.created[0]?.isVisible()).toBe(true);
    expect(presence).toEqual([true, false, true]);

    manager.close();
    expect(presence).toEqual([true, false, true, false]);
  });

  it("a hide asked while the first window still loads leaves nothing on screen", async () => {
    const presence: boolean[] = [];
    const factory = new FakeWindowFactory();
    const manager = createSlimeWindowManager({
      createWindow: factory.createWindow,
      screen: new FakeScreen([PRIMARY]),
      boundsStore: new FakeBoundsStore(),
      resolveAppUrl: (route: string) => `paseo://app${route}`,
      onPresenceChanged: (onScreen: boolean) => {
        presence.push(onScreen);
      },
    });

    await manager.show();
    manager.hide();
    factory.created[0]?.emit("ready-to-show");

    expect(manager.get().visible).toBe(false);
    expect(factory.created[0]?.isVisible()).toBe(false);
    expect(presence).toEqual([]);
  });

  it("a window that failed to load is built again by the next show", async () => {
    const { factory, manager } = createHarness();
    factory.loadFailure = new Error("load failed");

    await expect(manager.show()).rejects.toThrow("load failed");
    expect(manager.get().visible).toBe(false);
    expect(factory.created[0]?.destroyed).toBe(true);

    factory.loadFailure = null;
    await manager.show();
    expect(factory.created).toHaveLength(2);
    expect(factory.created[1]?.destroyed).toBe(false);
    expect(manager.get().visible).toBe(true);
  });

  it("hands every window it builds to the registration, once per window", async () => {
    const { factory } = createHarness();
    const registered: SlimeWindowInstance[] = [];
    const raw = createSlimeWindowManager({
      createWindow: factory.createWindow,
      screen: new FakeScreen([PRIMARY]),
      boundsStore: new FakeBoundsStore(),
      resolveAppUrl: (route: string) => `paseo://app${route}`,
      onWindowCreated: (win) => {
        registered.push(win);
      },
    });

    await raw.show();
    expect(registered).toEqual([factory.created[0]]);
    expect(registered[0]?.webContents.isDestroyed()).toBe(false);

    // A window built for a load that fails is registered as it is built, and the fresh window of
    // the next show registers in its turn.
    raw.close();
    factory.loadFailure = new Error("load failed");
    await expect(raw.show()).rejects.toThrow("load failed");
    factory.loadFailure = null;
    await raw.show();
    expect(registered).toEqual([factory.created[0], factory.created[1], factory.created[2]]);
    expect(factory.created[1]?.destroyed).toBe(true);
    expect(registered[2]?.webContents.isDestroyed()).toBe(false);
  });

  it("closes the window and recreates it on the next show", async () => {
    const { factory, manager } = createHarness();

    await manager.show();
    const first = factory.created[0];
    expect(first?.closable).toBe(false);
    manager.close();
    // The application's own close allowed itself the closability the window refuses the user.
    expect(first?.closable).toBe(true);
    expect(first?.destroyed).toBe(true);
    expect(manager.get().visible).toBe(false);

    await manager.show();
    expect(factory.created).toHaveLength(2);
    expect(factory.created[1]).not.toBe(first);
    expect(manager.get().visible).toBe(true);
  });

  it("with the Slime hidden, closing the last main window quits on Windows and Linux and does not on macOS", async () => {
    expect(
      shouldCloseSlimeAfterLastMainWindowClosed({ platform: "win32", remainingMainWindowCount: 0 }),
    ).toBe(true);
    expect(
      shouldCloseSlimeAfterLastMainWindowClosed({ platform: "linux", remainingMainWindowCount: 0 }),
    ).toBe(true);
    expect(
      shouldCloseSlimeAfterLastMainWindowClosed({
        platform: "darwin",
        remainingMainWindowCount: 0,
      }),
    ).toBe(false);
    expect(
      shouldCloseSlimeAfterLastMainWindowClosed({ platform: "win32", remainingMainWindowCount: 1 }),
    ).toBe(false);

    // The quit happens through window-all-closed once the Slime window is gone
    // too: the wiring main.ts runs when a main window closed closes the hidden
    // Slime on win32 and linux, and leaves it on macOS.
    const onWindows = createHarness();
    await onWindows.manager.show();
    onWindows.manager.hide();
    expect(
      closeSlimeAfterLastMainWindowClosed({
        platform: "win32",
        remainingMainWindowCount: 0,
        slimeWindowManager: onWindows.manager,
      }),
    ).toBe(true);
    expect(onWindows.factory.created[0]?.destroyed).toBe(true);

    const onMac = createHarness();
    await onMac.manager.show();
    onMac.manager.hide();
    expect(
      closeSlimeAfterLastMainWindowClosed({
        platform: "darwin",
        remainingMainWindowCount: 0,
        slimeWindowManager: onMac.manager,
      }),
    ).toBe(false);
    expect(onMac.factory.created[0]?.destroyed).toBe(false);
  });

  it("the Slime window refuses a navigation outside the application and opens no window", () => {
    const preventDefaults: number[] = [];
    const opened: string[] = [];
    const guards = new GuardSurface();
    installSlimeWindowNavigationGuards(guards.surface, {
      isApplicationUrl: (url) => url.startsWith("paseo://app"),
      openExternal: (url) => {
        opened.push(url);
      },
    });

    guards.willNavigate()(
      {
        preventDefault: () => {
          preventDefaults.push(1);
        },
      },
      "https://example.com",
    );
    expect(preventDefaults).toHaveLength(1);
    expect(opened).toEqual(["https://example.com"]);

    guards.willNavigate()(
      {
        preventDefault: () => {
          preventDefaults.push(1);
        },
      },
      "paseo://app/slime?surface=slime",
    );
    expect(preventDefaults).toHaveLength(1);
    expect(opened).toEqual(["https://example.com"]);

    expect(guards.windowOpen()).toBeDefined();
    expect(guards.windowOpen()({ url: "https://example.com" })).toEqual({ action: "deny" });
    expect(guards.windowOpen()({ url: "paseo://app/sessions" })).toEqual({ action: "deny" });
    expect(opened).toEqual(["https://example.com", "https://example.com"]);
  });

  it("the Slime window keeps subframes inside the application", () => {
    const preventDefaults: number[] = [];
    const guards = new GuardSurface();
    installSlimeWindowNavigationGuards(guards.surface, {
      isApplicationUrl: () => true,
      openExternal: () => undefined,
    });

    // A main frame navigation is left to the will-navigate guard.
    guards.frameNavigate()({
      isMainFrame: true,
      url: "https://example.com",
      preventDefault: () => {
        preventDefaults.push(1);
      },
    });
    expect(preventDefaults).toHaveLength(0);

    // A subframe may not reach the application scheme or a file, and an
    // unparseable URL is refused, as in the main windows.
    for (const url of ["paseo://app/evil", "file:///etc/passwd", "not a url"]) {
      guards.frameNavigate()({
        isMainFrame: false,
        url,
        preventDefault: () => {
          preventDefaults.push(1);
        },
      });
    }
    expect(preventDefaults).toHaveLength(3);

    // A subframe on the web is allowed, as in the main windows.
    guards.frameNavigate()({
      isMainFrame: false,
      url: "https://example.com",
      preventDefault: () => {
        preventDefaults.push(1);
      },
    });
    expect(preventDefaults).toHaveLength(3);
  });

  it("tells each live renderer when the Slime is shown or hidden", () => {
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const live = {
      webContents: {
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => {
          sent.push({ channel, payload });
        },
      },
    };
    const closed = {
      webContents: {
        isDestroyed: () => true,
        send: () => {
          throw new Error("a destroyed renderer receives nothing");
        },
      },
    };

    announceSlimeVisibility([live, closed], true);
    announceSlimeVisibility([live], false);

    expect(sent).toEqual([
      { channel: SLIME_VISIBILITY_EVENT, payload: { visible: true } },
      { channel: SLIME_VISIBILITY_EVENT, payload: { visible: false } },
    ]);
  });
});

/** A main window that records what it was asked to do, for the quick view and the voice. */
function fakeMainWindow(webContentsId: number, destroyed = false) {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const actions: string[] = [];
  return {
    webContentsId,
    sent,
    actions,
    isMinimized: () => false,
    restore: () => actions.push("restore"),
    show: () => actions.push("show"),
    focus: () => actions.push("focus"),
    webContents: {
      isDestroyed: () => destroyed,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload });
      },
    },
  };
}

describe("the commands of the quick view of the floating Slime", () => {
  it("opens a route in the preferred main window, raised, through a message and never a loadURL", () => {
    const first = fakeMainWindow(11);
    const second = fakeMainWindow(22);

    const delivery = sendSlimeRouteToMainWindow({
      windows: [first, second],
      preferredWebContentsId: 22,
      route: "/schedules",
    });

    expect(delivery).toEqual({ kind: "delivered", webContentsId: 22 });
    expect(second.actions).toEqual(["show", "focus"]);
    expect(second.sent).toEqual([
      { channel: SLIME_OPEN_ROUTE_EVENT, payload: { route: "/schedules" } },
    ]);
    expect(first.sent).toEqual([]);
    expect(first.actions).toEqual([]);
  });

  it("opens in the first main window when none is preferred", () => {
    const first = fakeMainWindow(11);
    const second = fakeMainWindow(22);

    const delivery = sendSlimeRouteToMainWindow({
      windows: [first, second],
      preferredWebContentsId: null,
      route: "/new",
    });

    expect(delivery).toEqual({ kind: "delivered", webContentsId: 11 });
    expect(first.sent).toEqual([{ channel: SLIME_OPEN_ROUTE_EVENT, payload: { route: "/new" } }]);
    expect(second.sent).toEqual([]);
  });

  it("restores a minimized window before it shows it", () => {
    const win = fakeMainWindow(11);
    win.isMinimized = () => true;

    sendSlimeRouteToMainWindow({
      windows: [win],
      preferredWebContentsId: null,
      route: "/schedules",
    });

    expect(win.actions).toEqual(["restore", "show", "focus"]);
  });

  it("hands the route to the next window that can be reached when the preferred one is gone", () => {
    const gone = fakeMainWindow(11, true);
    const next = fakeMainWindow(22);

    const delivery = sendSlimeRouteToMainWindow({
      windows: [gone, next],
      preferredWebContentsId: 11,
      route: "/schedules",
    });

    expect(delivery).toEqual({ kind: "delivered", webContentsId: 22 });
    expect(gone.sent).toEqual([]);
    expect(next.sent).toEqual([
      { channel: SLIME_OPEN_ROUTE_EVENT, payload: { route: "/schedules" } },
    ]);
  });

  it("answers no main window when none can be reached, and refuses a refused route untouched", () => {
    expect(
      sendSlimeRouteToMainWindow({ windows: [], preferredWebContentsId: null, route: "/new" }),
    ).toEqual({ kind: "no-main-window" });
    expect(
      sendSlimeRouteToMainWindow({
        windows: [fakeMainWindow(11, true)],
        preferredWebContentsId: null,
        route: "/new",
      }),
    ).toEqual({ kind: "no-main-window" });
    const untouched = fakeMainWindow(11);
    expect(
      sendSlimeRouteToMainWindow({
        windows: [untouched],
        preferredWebContentsId: null,
        route: "//host",
      }),
    ).toEqual({ kind: "refused" });
    expect(untouched.sent).toEqual([]);
    expect(untouched.actions).toEqual([]);
  });

  it("delivers through the hook it is given, so a loading renderer can queue the route", () => {
    const win = fakeMainWindow(11);
    const delivered: Array<{ id: number; route: string }> = [];

    const delivery = sendSlimeRouteToMainWindow({
      windows: [win],
      preferredWebContentsId: null,
      route: "/schedules",
      deliver: (target, route) => delivered.push({ id: target.webContentsId, route }),
    });

    expect(delivery).toEqual({ kind: "delivered", webContentsId: 11 });
    expect(delivered).toEqual([{ id: 11, route: "/schedules" }]);
    expect(win.sent).toEqual([]);
    expect(win.actions).toEqual(["show", "focus"]);
  });
});

describe("the voice window of the Slime", () => {
  it("picks the preferred main window, else the first reachable one, and none without one", () => {
    expect(
      pickSlimeVoiceWindowId({
        windows: [fakeMainWindow(11), fakeMainWindow(22)],
        preferredWebContentsId: 22,
      }),
    ).toBe(22);
    expect(
      pickSlimeVoiceWindowId({
        windows: [fakeMainWindow(11), fakeMainWindow(22)],
        preferredWebContentsId: null,
      }),
    ).toBe(11);
    expect(pickSlimeVoiceWindowId({ windows: [], preferredWebContentsId: null })).toBeNull();
  });

  it("never picks a window whose renderer is gone", () => {
    expect(
      pickSlimeVoiceWindowId({
        windows: [fakeMainWindow(11, true), fakeMainWindow(22)],
        preferredWebContentsId: 11,
      }),
    ).toBe(22);
    expect(
      pickSlimeVoiceWindowId({
        windows: [fakeMainWindow(11, true)],
        preferredWebContentsId: 11,
      }),
    ).toBeNull();
  });

  it("tells each main window whether it carries the voice", () => {
    const first = fakeMainWindow(11);
    const second = fakeMainWindow(22);
    const closed = fakeMainWindow(33, true);

    announceSlimeVoiceWindow({ windows: [first, second, closed], preferredWebContentsId: 22 });

    expect(first.sent).toEqual([{ channel: SLIME_VOICE_EVENT, payload: { isVoice: false } }]);
    expect(second.sent).toEqual([{ channel: SLIME_VOICE_EVENT, payload: { isVoice: true } }]);
    expect(closed.sent).toEqual([]);
  });
});

describe("the quick view of the floating window", () => {
  /** The harness of a manager whose window was shown and ready, at its default place. */
  async function shownHarness(): Promise<{
    factory: FakeWindowFactory;
    manager: SlimeWindowManager;
  }> {
    const factory = new FakeWindowFactory();
    const manager = createSlimeWindowManager({
      createWindow: factory.createWindow,
      screen: new FakeScreen([PRIMARY]),
      boundsStore: new FakeBoundsStore(),
      resolveAppUrl: (route: string) => `paseo://app${route}`,
    });
    await manager.show();
    factory.created[0]?.emit("ready-to-show");
    return { factory, manager };
  }

  const closedBounds = (): Rectangle => defaultWindowBounds();

  it("opens the drawer of 400 and takes the closed size back, anchored on the square of the figure", async () => {
    const { factory, manager } = await shownHarness();

    expect(manager.setQuickViewOpen(true, 500)).toBe(true);
    const open = factory.created[0]?.getBounds();
    expect(open?.width).toBe(SLIME_DRAWER_WIDTH);
    // The content of 500 and its chrome pass 640: the drawer is capped there.
    expect(open?.height).toBe(SLIME_DRAWER_MAX_HEIGHT);
    // The square of the figure stays where the owner put it: the drawer grows to the left and up.
    expect(slimeFigureOfWindowBounds(open!)).toEqual(defaultFigure());
    expect(open?.x).toBe(defaultFigure().x - (SLIME_DRAWER_WIDTH - 8 - SLIME_FIGURE_SIZE));

    expect(manager.setQuickViewOpen(false)).toBe(true);
    // The size comes back, the figure never moved.
    const closed = factory.created[0]?.getBounds();
    expect(closed?.width).toBe(SLIME_WINDOW_SIZE.width);
    expect(closed?.height).toBe(SLIME_WINDOW_SIZE.height);
    expect(slimeFigureOfWindowBounds(closed!)).toEqual(defaultFigure());
    expect(closed?.x).toBe(closedBounds().x);
    expect(closed?.y).toBe(closedBounds().y);
  });

  it("sizes the open drawer again for the content the renderer measured", async () => {
    const { factory, manager } = await shownHarness();
    expect(manager.setQuickViewContentHeight(300)).toBe(false);

    expect(manager.setQuickViewOpen(true, 500)).toBe(true);
    expect(manager.setQuickViewContentHeight(300)).toBe(true);
    const bounds = factory.created[0]?.getBounds();
    expect(bounds?.width).toBe(SLIME_DRAWER_WIDTH);
    expect(bounds?.height).toBe(300 + 2 * 8 + 6 + SLIME_FIGURE_SIZE);
    expect(slimeFigureOfWindowBounds(bounds!)).toEqual(defaultFigure());

    // A clamp that fires while the drawer is open keeps the measured height.
    manager.setQuickViewContentHeight(320);
    const again = factory.created[0]?.getBounds();
    expect(again?.height).toBe(320 + 2 * 8 + 6 + SLIME_FIGURE_SIZE);
  });

  it("answers false without a window and for a destroyed one", async () => {
    const { manager } = createHarness();
    expect(manager.setQuickViewOpen(true, 300)).toBe(false);

    const { factory, manager: withWindow } = await shownHarness();
    withWindow.close();
    expect(factory.created[0]?.destroyed).toBe(true);
    expect(withWindow.setQuickViewOpen(true, 300)).toBe(false);
    expect(withWindow.setQuickViewOpen(false)).toBe(false);
  });

  it("keeps a height reported while the drawer stood closed for its next open", async () => {
    const { factory, manager } = await shownHarness();

    // The report reaches main while the drawer still stands closed (the renderer measures as
    // soon as it draws the drawer, the open command may arrive after): it is kept, not dropped.
    expect(manager.setQuickViewContentHeight(220)).toBe(false);

    expect(manager.setQuickViewOpen(true)).toBe(true);
    const open = factory.created[0]?.getBounds();
    expect(open?.width).toBe(SLIME_DRAWER_WIDTH);
    expect(open?.height).toBe(220 + 2 * 8 + 6 + SLIME_FIGURE_SIZE);
    expect(slimeFigureOfWindowBounds(open!)).toEqual(defaultFigure());

    // A small content opens at the minimum of the drawer, never smaller.
    expect(manager.setQuickViewOpen(false)).toBe(true);
    expect(manager.setQuickViewContentHeight(40)).toBe(false);
    expect(manager.setQuickViewOpen(true)).toBe(true);
    expect(factory.created[0]?.getBounds()?.height).toBe(SLIME_DRAWER_MIN_HEIGHT);
  });

  it("hiding collapses the window, so a show brings the Slime at its closed size", async () => {
    const { factory, manager } = await shownHarness();
    expect(manager.setQuickViewOpen(true, 500)).toBe(true);
    manager.hide();
    const collapsed = factory.created[0]?.getBounds();
    expect(collapsed?.width).toBe(SLIME_WINDOW_SIZE.width);
    expect(collapsed?.height).toBe(SLIME_WINDOW_SIZE.height);
    expect(manager.setQuickViewOpen(true, 300)).toBe(true);
    expect(factory.created[0]?.getBounds()?.width).toBe(SLIME_DRAWER_WIDTH);
    manager.hide();
    await manager.show();
    const shown = factory.created[0]?.getBounds();
    expect(shown?.width).toBe(SLIME_WINDOW_SIZE.width);
    expect(shown?.height).toBe(SLIME_WINDOW_SIZE.height);
    expect(shown?.x).toBe(collapsed?.x);
    expect(shown?.y).toBe(collapsed?.y);
  });

  it("a clamp while the quick view is open keeps the drawer size it has", async () => {
    const factory = new FakeWindowFactory();
    const screen = new FakeScreen([PRIMARY, SECONDARY_RIGHT]);
    const manager = createSlimeWindowManager({
      createWindow: factory.createWindow,
      screen,
      boundsStore: new FakeBoundsStore({ x: 3200, y: 400 }),
      resolveAppUrl: (route: string) => `paseo://app${route}`,
    });
    await manager.show();
    factory.created[0]?.emit("ready-to-show");
    expect(manager.setQuickViewOpen(true, 300)).toBe(true);
    screen.emitDisplayRemoved();
    const bounds = factory.created[0]?.getBounds();
    expect(bounds?.width).toBe(SLIME_DRAWER_WIDTH);
    expect(bounds?.height).toBe(300 + 2 * 8 + 6 + SLIME_FIGURE_SIZE);
  });

  it("a position saved while the quick view was open restores the closed size", async () => {
    // The store keeps the place of the square of the figure: what comes back is the Slime,
    // closed, with its square at the place that was saved.
    const { factory, manager } = createHarness({ x: 1564, y: 640 });
    await manager.show();
    factory.created[0]?.emit("ready-to-show");
    const bounds = factory.created[0]?.getBounds();
    expect(bounds?.width).toBe(SLIME_WINDOW_SIZE.width);
    expect(bounds?.height).toBe(SLIME_WINDOW_SIZE.height);
    expect(slimeFigureOfWindowBounds(bounds!)).toEqual({ x: 1564, y: 640 });
    expect(bounds?.x).toBe(1564 - 100);
    expect(bounds?.y).toBe(640 - 108);
  });

  it("moves the window with the pointer, following the hand exactly, and keeps the square when it lets go", async () => {
    vi.useFakeTimers();
    const { factory, boundsStore, manager } = createHarness();

    await manager.show();
    factory.created[0]?.emit("ready-to-show");
    expect(manager.endPointerDrag()).toBe(false);
    // The threshold and the throttle live in the renderer: the manager takes the content points.
    // The renderer measures the pointer against the window it sees, so a move is fed as
    // `mouse - window` of that moment, and the window must follow the mouse exactly.
    const start = defaultWindowBounds();
    let mouse = { x: start.x + 20, y: start.y + 20 };
    expect(manager.beginPointerDrag({ x: 20, y: 20 })).toBe(true);
    let windowBounds = start;
    for (let step = 0; step < 80; step += 1) {
      mouse = { x: mouse.x - 5, y: mouse.y - 5 };
      const point = {
        x: mouse.x - windowBounds.x,
        y: mouse.y - windowBounds.y,
      };
      expect(manager.movePointerDrag(point)).toBe(true);
      windowBounds = factory.created[0]!.getBounds();
      expect(windowBounds.x).toBe(start.x + (mouse.x - (start.x + 20)));
      expect(windowBounds.y).toBe(start.y + (mouse.y - (start.y + 20)));
    }
    // 80 moves of 5: the window walked the whole way with the hand.
    expect(windowBounds.x).toBe(start.x - 400);
    expect(windowBounds.y).toBe(start.y - 400);
    expect(slimeFigureOfWindowBounds(windowBounds)).toEqual({
      x: defaultFigure().x - 400,
      y: defaultFigure().y - 400,
    });

    // A drag that pushes the figure against an edge is clamped, and keeps following exactly
    // once the hand comes back: the renderer measures against the window it sees.
    mouse = { x: mouse.x + 500, y: mouse.y };
    windowBounds = factory.created[0]!.getBounds();
    manager.movePointerDrag({ x: mouse.x - windowBounds.x, y: mouse.y - windowBounds.y });
    const clamped = factory.created[0]!.getBounds();
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(PRIMARY.workArea.width);
    mouse = { x: clamped.x - 60, y: mouse.y + 10 };
    manager.movePointerDrag({ x: mouse.x - clamped.x, y: mouse.y - clamped.y });
    const back = factory.created[0]!.getBounds();
    // The hand came back 60 and the window follows it, from the place the drag began at.
    expect(back.x).toBe(clamped.x - 80);
    expect(back.y).toBe(clamped.y + 10);
    expect(manager.endPointerDrag()).toBe(true);
    expect(manager.isIgnoringMouseEvents()).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    const finalBounds = factory.created[0]?.getBounds();
    expect(boundsStore.saves.at(-1)).toEqual(slimeFigureOfWindowBounds(finalBounds!));
  });

  it("a drag while the quick view is open keeps the drawer, never the closed size", async () => {
    vi.useFakeTimers();
    const { factory, manager } = await shownHarness();
    const closed = factory.created[0]!.getBounds();
    expect(manager.setQuickViewOpen(true, 300)).toBe(true);
    const open = factory.created[0]!.getBounds();

    expect(manager.beginPointerDrag({ x: 100, y: 100 })).toBe(true);
    expect(manager.movePointerDrag({ x: 60, y: 90 })).toBe(true);
    const moved = factory.created[0]!.getBounds();
    // The drawer keeps its width and its measured height while the window follows the hand.
    expect(moved.width).toBe(SLIME_DRAWER_WIDTH);
    expect(moved.height).toBe(open.height);
    expect(moved.x).toBe(open.x - 40);
    expect(moved.y).toBe(open.y - 10);
    // And never the closed size.
    expect(moved.height).toBeGreaterThan(closed.height);
    expect(slimeFigureOfWindowBounds(moved)).toEqual({
      x: defaultFigure().x - 40,
      y: defaultFigure().y - 10,
    });

    manager.endPointerDrag();
  });

  it("lets the clicks of the empty parts through, and takes them back", async () => {
    const { factory, manager } = createHarness();

    await manager.show();
    const win = factory.created[0];
    expect(manager.isIgnoringMouseEvents()).toBe(false);
    expect(manager.setIgnoreMouseEvents(true)).toBe(true);
    expect(manager.isIgnoringMouseEvents()).toBe(true);
    expect(win?.ignoreMouseCalls).toEqual([true]);
    expect(manager.setIgnoreMouseEvents(false)).toBe(true);
    expect(manager.isIgnoringMouseEvents()).toBe(false);
    expect(win?.ignoreMouseCalls).toEqual([true, false]);

    manager.close();
    expect(manager.setIgnoreMouseEvents(true)).toBe(false);
  });

  it("refuses the pass-through on Linux and resets it on hide and show", async () => {
    const factory = new FakeWindowFactory();
    const manager = createSlimeWindowManager({
      createWindow: factory.createWindow,
      screen: new FakeScreen([PRIMARY]),
      boundsStore: new FakeBoundsStore(),
      resolveAppUrl: (route: string) => `paseo://app${route}`,
      platform: "linux",
    });
    await manager.show();
    const win = factory.created[0];

    // Linux: forward never reaches the renderer there, so once ignored the window could never
    // take the clicks back: the request is refused and the window keeps its clicks.
    expect(manager.setIgnoreMouseEvents(true)).toBe(false);
    expect(manager.isIgnoringMouseEvents()).toBe(false);
    expect(win?.ignoreMouseCalls).toEqual([]);
    expect(manager.setIgnoreMouseEvents(false)).toBe(true);
    expect(win?.ignoreMouseCalls).toEqual([false]);

    // On the platforms that take the pass-through, a hide and a show reset it: a renderer that
    // asked for it and went quiet never leaves the window deaf.
    const onMac = createHarness();
    await onMac.manager.show();
    const macWin = onMac.factory.created[0];
    expect(onMac.manager.setIgnoreMouseEvents(true)).toBe(true);
    expect(macWin?.ignoreMouseCalls).toEqual([true]);
    onMac.manager.hide();
    expect(onMac.manager.isIgnoringMouseEvents()).toBe(false);
    expect(macWin?.ignoreMouseCalls).toEqual([true, false]);
    await onMac.manager.show();
    expect(onMac.manager.isIgnoringMouseEvents()).toBe(false);
    // The reset only asks the window when it had something to reset.
    expect(macWin?.ignoreMouseCalls).toEqual([true, false]);
  });

  it("answers the drag, the drawer height and the clicks from the IPC of the renderer", async () => {
    const { factory, manager } = createHarness();
    const ipc = new FakeIpcRegistry();
    registerSlimeIpc({ manager, ipc });

    await manager.show();
    factory.created[0]?.emit("ready-to-show");
    expect(await ipc.call("paseo:slime:drag-begin", { x: 40, y: 40 })).toBe(true);
    expect(await ipc.call("paseo:slime:drag-move", { x: 80, y: 60 })).toBe(true);
    expect(await ipc.call("paseo:slime:drag-end")).toBe(true);
    expect(await ipc.call("paseo:slime:quick-view", true, 300)).toBe(true);
    expect(factory.created[0]?.getBounds().width).toBe(SLIME_DRAWER_WIDTH);
    expect(await ipc.call("paseo:slime:drawer-height", 260)).toBe(true);
    expect(factory.created[0]?.getBounds().height).toBe(260 + 2 * 8 + 6 + SLIME_FIGURE_SIZE);
    expect(await ipc.call("paseo:slime:quick-view", false)).toBe(true);
    expect(await ipc.call("paseo:slime:ignore-mouse", true)).toBe(true);
    expect(manager.isIgnoringMouseEvents()).toBe(true);
    // Garbage is refused without touching anything.
    expect(await ipc.call("paseo:slime:drag-move", { x: "a", y: 1 })).toBe(false);
    expect(await ipc.call("paseo:slime:drawer-height", "tall")).toBe(false);
    expect(await ipc.call("paseo:slime:ignore-mouse", "yes")).toBe(false);
    expect(await ipc.call("paseo:slime:quick-view", "open")).toBe(false);
  });
});

describe("createSlimeWindowBoundsStore", () => {
  const directories = new Set<string>();

  afterEach(async () => {
    await Promise.all(
      [...directories].map(async (directory) => {
        await rm(directory, { recursive: true, force: true });
      }),
    );
    directories.clear();
  });

  it("round-trips the square of the figure through slime-window-state.json, as version 2", async () => {
    const userDataPath = await mkdtemp(path.join(os.tmpdir(), "paseo-slime-window-"));
    directories.add(userDataPath);
    const store = createSlimeWindowBoundsStore({ userDataPath });

    expect(await store.load()).toBeNull();
    await store.save({ x: 340, y: 520 });
    expect(await store.load()).toEqual({ x: 340, y: 520 });

    const persisted = JSON.parse(
      await readFile(path.join(userDataPath, SLIME_WINDOW_STATE_FILENAME), "utf8"),
    ) as { version: number; figure: { x: number; y: number } };
    expect(persisted.version).toBe(2);
    expect(persisted.figure).toEqual({ x: 340, y: 520 });
    expect(await readdir(userDataPath)).toEqual([SLIME_WINDOW_STATE_FILENAME]);
  });

  // COMPAT(slimeFigureState): added in v0.23.0, remove gate after 2027-06-27. Version 1 kept the
  // top left of a window of 180 by 220 whose figure sat at its top right, 116 right and 8 down
  // of that corner.
  it("reads a version 1 document as the figure place it named", async () => {
    const userDataPath = await mkdtemp(path.join(os.tmpdir(), "paseo-slime-window-"));
    directories.add(userDataPath);
    await writeFile(
      path.join(userDataPath, SLIME_WINDOW_STATE_FILENAME),
      `${JSON.stringify({ version: 1, position: { x: 1724, y: 844 } }, null, 2)}\n`,
      "utf8",
    );
    const store = createSlimeWindowBoundsStore({ userDataPath });

    expect(await store.load()).toEqual({ x: 1724 + 116, y: 844 + 8 });
  });

  it("drops a stored position that lacks usable coordinates", async () => {
    const userDataPath = await mkdtemp(path.join(os.tmpdir(), "paseo-slime-window-"));
    directories.add(userDataPath);
    const store = createSlimeWindowBoundsStore({ userDataPath });
    await store.save({ x: Number.NaN, y: 12 });

    expect(await store.load()).toBeNull();
  });

  it("treats an unreadable state file as nothing saved, instead of failing the session", async () => {
    const userDataPath = await mkdtemp(path.join(os.tmpdir(), "paseo-slime-window-"));
    directories.add(userDataPath);
    // A directory in place of the file: readFile fails with something that is neither the
    // missing file nor a broken JSON document.
    await mkdir(path.join(userDataPath, SLIME_WINDOW_STATE_FILENAME), { recursive: true });
    const store = createSlimeWindowBoundsStore({ userDataPath });

    expect(await store.load()).toBeNull();
  });

  it("drops a document of an unknown version", async () => {
    const userDataPath = await mkdtemp(path.join(os.tmpdir(), "paseo-slime-window-"));
    directories.add(userDataPath);
    await writeFile(
      path.join(userDataPath, SLIME_WINDOW_STATE_FILENAME),
      `${JSON.stringify({ version: 3, figure: { x: 1, y: 2 } }, null, 2)}\n`,
      "utf8",
    );
    const store = createSlimeWindowBoundsStore({ userDataPath });

    expect(await store.load()).toBeNull();
  });
});
