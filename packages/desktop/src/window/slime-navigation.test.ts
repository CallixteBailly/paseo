import { describe, expect, it } from "vitest";
import { SLIME_OPEN_ROUTE_EVENT } from "./slime-window";
import { registerSlimeRouteIpc, SlimeRouteNavigator } from "./slime-navigation";

/** A main window that records what it was asked to do, for the navigator. */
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

type FakeWindow = ReturnType<typeof fakeMainWindow>;

interface Harness {
  navigator: SlimeRouteNavigator;
  /** The windows the deps answer, in the order they were opened. */
  windows: FakeWindow[];
  /** The routes a main window opened on, in the order they were asked. */
  createdOnRoute: string[];
  setPreferred(id: number | null): void;
  /** Marks a window's renderer as up, the way its handshake does at mount. */
  ready(id: number): void;
}

function harness(): Harness {
  const windows: FakeWindow[] = [];
  let preferred: number | null = null;
  const createdOnRoute: string[] = [];
  const navigator = new SlimeRouteNavigator({
    windows: () => windows,
    preferredWebContentsId: () => preferred,
    openMainWindowOnRoute: async (route) => {
      createdOnRoute.push(route);
    },
  });
  return {
    navigator,
    windows,
    createdOnRoute,
    setPreferred: (id) => {
      preferred = id;
    },
    ready: (id) => {
      navigator.ready(id);
    },
  };
}

/** The handlers the registration answers, keyed by channel, with a sender of a known window. */
function registeredHandlers(navigator: SlimeRouteNavigator) {
  const handlers: Record<
    string,
    (event: { sender: { id: number } }, ...args: unknown[]) => unknown
  > = {};
  registerSlimeRouteIpc({
    navigator,
    ipc: {
      handle: (channel, listener) => {
        handlers[channel] = listener as (event: { sender: { id: number } }) => unknown;
      },
    },
  });
  return handlers;
}

describe("the navigator of the routes of the quick view", () => {
  it("refuses a route that is no route of the app and touches no window", async () => {
    const app = harness();
    const win = fakeMainWindow(11);
    app.windows.push(win);
    app.ready(11);

    await expect(app.navigator.navigate("//host")).resolves.toBe(false);
    await expect(app.navigator.navigate("javascript:alert(1)")).resolves.toBe(false);
    expect(win.sent).toEqual([]);
    expect(win.actions).toEqual([]);
    expect(app.createdOnRoute).toEqual([]);
  });

  it("delivers a valid route to the preferred window, raised, and answers true", async () => {
    const app = harness();
    const first = fakeMainWindow(11);
    const second = fakeMainWindow(22);
    app.windows.push(first, second);
    app.ready(11);
    app.ready(22);
    app.setPreferred(22);

    await expect(app.navigator.navigate("/schedules")).resolves.toBe(true);
    expect(second.sent).toEqual([
      { channel: SLIME_OPEN_ROUTE_EVENT, payload: { route: "/schedules" } },
    ]);
    expect(second.actions).toEqual(["show", "focus"]);
    expect(first.sent).toEqual([]);
  });

  it("hands the route to the next window that can be reached when the preferred one is gone", async () => {
    const app = harness();
    const gone = fakeMainWindow(11, true);
    const next = fakeMainWindow(22);
    app.windows.push(gone, next);
    app.ready(22);
    app.setPreferred(11);

    await expect(app.navigator.navigate("/schedules")).resolves.toBe(true);
    expect(gone.sent).toEqual([]);
    expect(next.sent).toEqual([
      { channel: SLIME_OPEN_ROUTE_EVENT, payload: { route: "/schedules" } },
    ]);
  });

  it("queues the route for a renderer that is still loading, and hands it at the handshake", async () => {
    const app = harness();
    const win = fakeMainWindow(11);
    app.windows.push(win);
    app.setPreferred(11);

    await expect(app.navigator.navigate("/new?serverId=h1")).resolves.toBe(true);
    // Nothing sent: the window is loading, and its raise still happened.
    expect(win.sent).toEqual([]);
    expect(win.actions).toEqual(["show", "focus"]);
    // The handshake hands the queued route back for the renderer to navigate itself.
    expect(app.navigator.ready(11)).toBe("/new?serverId=h1");
    expect(app.navigator.ready(11)).toBeNull();
  });

  it("delivers at once to a window whose renderer has been up since its mount", async () => {
    const app = harness();
    const win = fakeMainWindow(11);
    app.windows.push(win);
    app.ready(11);

    await expect(app.navigator.navigate("/schedules")).resolves.toBe(true);
    expect(win.sent).toEqual([
      { channel: SLIME_OPEN_ROUTE_EVENT, payload: { route: "/schedules" } },
    ]);
  });

  it("waits for the handshake again after the renderer started loading, and drops a route whose window closed", async () => {
    const app = harness();
    const win = fakeMainWindow(11);
    app.windows.push(win);
    app.ready(11);

    // A main frame navigation started: the routes wait for the handshake again.
    app.navigator.windowLoading(11);
    await app.navigator.navigate("/schedules");
    expect(win.sent).toEqual([]);

    // The window closed without its handshake: its route waits no more.
    app.navigator.windowClosed(11);
    expect(app.navigator.ready(11)).toBeNull();
  });

  it("opens a main window on the route when none can take it", async () => {
    const app = harness();

    await expect(app.navigator.navigate("/schedules")).resolves.toBe(true);
    expect(app.createdOnRoute).toEqual(["/schedules"]);
  });

  it("never opens a window for a refused route", async () => {
    const app = harness();

    await expect(app.navigator.navigate("//host")).resolves.toBe(false);
    expect(app.createdOnRoute).toEqual([]);
  });

  it("opens one window for two commands at once, and the second route waits for its handshake", async () => {
    const windows: FakeWindow[] = [];
    const opened: string[] = [];
    let resolveCreation: () => void = () => {};
    const creation = new Promise<void>((resolve) => {
      resolveCreation = resolve;
    });
    const navigator = new SlimeRouteNavigator({
      windows: () => windows,
      preferredWebContentsId: () => null,
      openMainWindowOnRoute: async (route) => {
        opened.push(route);
        await creation;
      },
    });

    const firstRoute = navigator.navigate("/schedules");
    const secondRoute = navigator.navigate("/new?serverId=h1");
    // The window the first command opened joins the registry before the second delivers.
    const created = fakeMainWindow(11);
    windows.push(created);
    resolveCreation();
    await expect(firstRoute).resolves.toBe(true);
    await expect(secondRoute).resolves.toBe(true);
    // One window opened, on the route of the first command; the second waits for the handshake
    // of the renderer the window is loading.
    expect(opened).toEqual(["/schedules"]);
    expect(created.sent).toEqual([]);
    expect(navigator.ready(11)).toBe("/new?serverId=h1");
  });

  it("registers the command, the handshake of a renderer, and the voice of the Slime", async () => {
    const app = harness();
    const win = fakeMainWindow(11);
    const other = fakeMainWindow(22);
    app.windows.push(win, other);
    app.ready(11);
    app.ready(22);
    app.setPreferred(22);
    const handlers = registeredHandlers(app.navigator);

    await expect(
      handlers["paseo:slime:navigate-main-window"]({ sender: { id: 22 } }, "/schedules"),
    ).resolves.toBe(true);
    expect(other.sent).toEqual([
      { channel: SLIME_OPEN_ROUTE_EVENT, payload: { route: "/schedules" } },
    ]);
    await expect(
      handlers["paseo:slime:navigate-main-window"]({ sender: { id: 22 } }, "//host"),
    ).resolves.toBe(false);

    // The handshake of a renderer that was loading takes its queued route.
    app.navigator.windowLoading(11);
    app.setPreferred(11);
    await expect(
      handlers["paseo:slime:navigate-main-window"]({ sender: { id: 11 } }, "/new"),
    ).resolves.toBe(true);
    expect(win.sent).toEqual([]);
    expect(handlers["paseo:slime:route-ready"]({ sender: { id: 11 } })).toBe("/new");

    // The ask announces the current fact to every window before it answers, so
    // a window that asks cannot keep a stale one.
    app.setPreferred(22);
    expect(handlers["paseo:slime:voice"]({ sender: { id: 22 } })).toBe(true);
    expect(win.sent).toEqual([{ channel: "paseo:event:slime-voice", payload: { isVoice: false } }]);
    expect(other.sent).toEqual([
      { channel: SLIME_OPEN_ROUTE_EVENT, payload: { route: "/schedules" } },
      { channel: "paseo:event:slime-voice", payload: { isVoice: true } },
    ]);
    expect(handlers["paseo:slime:voice"]({ sender: { id: 11 } })).toBe(false);
    expect(handlers["paseo:slime:voice"]({ sender: { id: 33 } })).toBe(false);
  });
});
