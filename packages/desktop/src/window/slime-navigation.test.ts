import { describe, expect, it } from "vitest";
import { SLIME_OPEN_ROUTE_EVENT } from "./slime-window";
import {
  createSlimePreferredWindow,
  registerSlimeRouteIpc,
  SlimeRouteNavigator,
} from "./slime-navigation";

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

describe("the preferred main window", () => {
  it("the focused window wins, and becomes the one remembered", () => {
    const windows = [fakeMainWindow(11), fakeMainWindow(22)];
    const preferred = createSlimePreferredWindow(() => windows);

    expect(preferred.preferred(22)).toBe(22);
    expect(preferred.preferred(11)).toBe(11);
  });

  it("without a focus, the window the owner worked in last keeps the route and the voice", () => {
    const windows = [fakeMainWindow(11), fakeMainWindow(22)];
    const preferred = createSlimePreferredWindow(() => windows);
    preferred.focused(22);

    expect(preferred.preferred(null)).toBe(22);
    expect(preferred.preferred(null)).toBe(22);
  });

  it("a remembered window that closed leaves the memory to nothing", () => {
    const windows = [fakeMainWindow(11), fakeMainWindow(22)];
    const preferred = createSlimePreferredWindow(() => windows);
    preferred.focused(22);
    preferred.closed(22);

    expect(preferred.preferred(null)).toBeNull();
    expect(preferred.preferred(11)).toBe(11);
    // The memory follows the focus again, and a window that closed is never remembered.
    preferred.closed(11);
    expect(preferred.preferred(null)).toBeNull();
  });

  it("a remembered window that no longer exists is forgotten as well", () => {
    const windows: FakeWindow[] = [fakeMainWindow(22)];
    const preferred = createSlimePreferredWindow(() => windows);
    preferred.focused(22);
    windows.length = 0;

    expect(preferred.preferred(null)).toBeNull();
  });
});

describe("the routes queued for a loading renderer", () => {
  it("the last of two routes queued wins, the newest command of the owner", async () => {
    const app = harness();
    const win = fakeMainWindow(11);
    app.windows.push(win);
    app.setPreferred(11);
    app.navigator.windowLoading(11);

    await app.navigator.navigate("/schedules");
    await app.navigator.navigate("/new?serverId=h1");

    expect(app.navigator.ready(11)).toBe("/new?serverId=h1");
    expect(win.sent).toEqual([]);
  });
});

describe("a creation that fails to open a window", () => {
  /** A creation that fails every time, as a window that never loads does, after its own time. */
  function failingNavigator(opened: string[]): SlimeRouteNavigator {
    return new SlimeRouteNavigator({
      windows: () => [],
      preferredWebContentsId: () => null,
      openMainWindowOnRoute: async (route) => {
        opened.push(route);
        await new Promise((resolve) => setTimeout(resolve, 0));
        throw new Error("the window never opened");
      },
    });
  }

  it("a command that waited on it opens one in turn, and two commands open one window", async () => {
    const windows: FakeWindow[] = [];
    const opened: string[] = [];
    let failNext = true;
    let rejectCreation: (error: Error) => void = () => {};
    const creation = new Promise<void>(() => {
      rejectCreation = reject as never;
    });
    const navigator = new SlimeRouteNavigator({
      windows: () => windows,
      preferredWebContentsId: () => null,
      openMainWindowOnRoute: async (route) => {
        opened.push(route);
        if (failNext) {
          failNext = false;
          await creation;
          return;
        }
        const win = fakeMainWindow(11 + opened.length);
        windows.push(win);
      },
    });

    const firstRoute = navigator.navigate("/schedules");
    const secondRoute = navigator.navigate("/new?serverId=h1");
    await Promise.resolve();
    rejectCreation(new Error("the window never opened"));
    await expect(firstRoute).resolves.toBe(true);
    await expect(secondRoute).resolves.toBe(true);
    // One window opened in turn, on the route of the first command; the second was delivered
    // into it once its renderer answered the handshake.
    expect(opened).toEqual(["/schedules", "/schedules"]);
    expect(navigator.ready(windows[0]?.webContentsId ?? 0)).toBe("/new?serverId=h1");
  });

  it("a creation that fails again is the failure of the command: no window is opened without end", async () => {
    const opened: string[] = [];
    const navigator = failingNavigator(opened);

    await expect(navigator.navigate("/schedules")).resolves.toBe(false);
    // The attempt, and one in turn through the guard: then the command is answered.
    expect(opened).toEqual(["/schedules", "/schedules"]);
  });

  it("two commands on a creation that never succeeds each stop at their own attempt in turn", async () => {
    const opened: string[] = [];
    const navigator = failingNavigator(opened);

    const firstRoute = navigator.navigate("/schedules");
    const secondRoute = navigator.navigate("/new?serverId=h1");
    await expect(firstRoute).resolves.toBe(false);
    await expect(secondRoute).resolves.toBe(false);
    // Two creations by each command, at most: the second waited on both of the first before it
    // opened in turn, once.
    expect(opened.length).toBeLessThanOrEqual(4);
    expect(opened.length).toBeGreaterThanOrEqual(3);
  });
});
