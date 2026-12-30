import { describe, expect, it } from "vitest";
import { createDesktopWindowOwner, type OwnedDesktopWindow } from "./desktop-window-owner.js";
import { createOwnedWindowRegistry } from "./owned-window-registry.js";

interface Target {
  id: string;
}

function harness() {
  const windows: OwnedDesktopWindow<Target>[] = [];
  const launches: Array<{
    initialRoute: string | null;
    restoreWindowState: boolean;
    hidden: boolean | undefined;
  }> = [];
  const sent: Array<{ webContentsId: number; target: Target }> = [];
  const closedHandlers = new Map<number, (webContentsId: number) => void>();
  const registry = createOwnedWindowRegistry<OwnedDesktopWindow<Target>>({
    webContentsId: (window) => window.webContentsId,
    isDestroyed: (window) => window.isDestroyed(),
  });
  // What each window was told: how many times shown and focused, and whether it is visible.
  const told = new Map<
    number,
    { visible: boolean; shown: number; focused: number; minimized: boolean }
  >();
  let nextId = 1;
  let focused: OwnedDesktopWindow<Target> | null = null;
  const makeWindow = (webContentsId: number): OwnedDesktopWindow<Target> => {
    const state = { visible: true, shown: 0, focused: 0, minimized: false };
    told.set(webContentsId, state);
    return {
      webContentsId,
      isDestroyed: () => false,
      isVisible: () => state.visible,
      isMinimized: () => state.minimized,
      restore: () => {
        state.minimized = false;
      },
      show: () => {
        state.visible = true;
        state.shown += 1;
      },
      focus: () => {
        state.focused += 1;
      },
      sendNavigation: (target) => sent.push({ webContentsId, target }),
    };
  };
  const addUnownedWindow = (webContentsId: number): OwnedDesktopWindow<Target> => {
    const window = makeWindow(webContentsId);
    windows.push(window);
    return window;
  };
  const owner = createDesktopWindowOwner<Target>({
    async create(input) {
      launches.push({
        initialRoute: input.initialRoute,
        restoreWindowState: input.restoreWindowState,
        hidden: input.hidden,
      });
      const id = nextId++;
      const window = makeWindow(id);
      // A window opened hidden waits unseen until something shows it.
      if (input.hidden) told.get(id)!.visible = false;
      windows.push(window);
      registry.add(window);
      closedHandlers.set(id, input.onClosed);
      input.onCreated(id);
      return window;
    },
    windows: () => registry.windows(),
    focusedWindow: () => registry.focused(focused),
    navigationRoute: (target) => `/agent/${target.id}`,
    deliverNavigation: (_id, target) => target,
  });
  return {
    owner,
    launches,
    sent,
    windows,
    told,
    addUnownedWindow,
    setFocused: (window: OwnedDesktopWindow<Target>) => {
      focused = window;
    },
    close: (id: number) => {
      registry.remove(id);
      closedHandlers.get(id)?.(id);
    },
  };
}

describe("desktop window owner", () => {
  it("restores only primary launches and routes pending projects per window", async () => {
    const h = harness();
    await h.owner.openPrimary({ pendingProjectPath: " /project/a " });
    await h.owner.openAdditional({ pendingProjectPath: "/project/b" });
    expect(h.launches).toEqual([
      { initialRoute: null, restoreWindowState: true, hidden: false },
      { initialRoute: null, restoreWindowState: false, hidden: false },
    ]);
    expect(h.owner.takePendingProject(1)).toBe("/project/a");
    expect(h.owner.takePendingProject(2)).toBe("/project/b");
  });

  it("focuses an existing window and delivers navigation through its inbox", async () => {
    const h = harness();
    await h.owner.openPrimary();
    h.setFocused(h.windows[0]);
    await h.owner.openOrFocusNavigation({ id: "agent-7" });
    expect(h.launches).toHaveLength(1);
    expect(h.sent).toEqual([{ webContentsId: 1, target: { id: "agent-7" } }]);
  });

  it("prefers the sender window when preferredWindow is specified", async () => {
    const h = harness();
    await h.owner.openPrimary();
    await h.owner.openAdditional();
    h.setFocused(h.windows[0]);

    await h.owner.openOrFocusNavigation({ id: "agent-9" }, { preferredWindow: h.windows[1] });
    expect(h.sent).toEqual([{ webContentsId: 2, target: { id: "agent-9" } }]);
  });

  it("accepts a preferred window wrapper matching an owned webContentsId", async () => {
    const h = harness();
    await h.owner.openPrimary();
    await h.owner.openAdditional();
    h.setFocused(h.windows[0]);

    const preferredWrapper = { ...h.windows[1] };
    await h.owner.openOrFocusNavigation({ id: "agent-10" }, { preferredWindow: preferredWrapper });
    expect(h.sent).toEqual([{ webContentsId: 2, target: { id: "agent-10" } }]);
  });

  it("removes pending routing state when a window closes", async () => {
    const h = harness();
    await h.owner.openAdditional({ pendingProjectPath: "/project/a" });
    h.close(1);
    expect(h.owner.takePendingProject(1)).toBeNull();
  });

  it("never selects a non app-owned popup as focused or fallback navigation target", async () => {
    const h = harness();
    await h.owner.openPrimary();
    const popup = h.addUnownedWindow(99);
    h.setFocused(popup);

    await h.owner.openOrFocusNavigation({ id: "agent-1" });

    expect(h.launches).toHaveLength(1);
    expect(h.sent).toEqual([{ webContentsId: 1, target: { id: "agent-1" } }]);
  });

  it("evicts closed app-owned windows from the registry", async () => {
    const h = harness();
    await h.owner.openPrimary();
    h.addUnownedWindow(99);
    h.close(1);
    h.setFocused(h.windows[0]);

    await h.owner.restoreWhenActivated();
    expect(h.launches).toEqual([
      { initialRoute: null, restoreWindowState: true, hidden: false },
      { initialRoute: null, restoreWindowState: true, hidden: false },
    ]);

    await h.owner.openOrFocusNavigation({ id: "agent-7" });
    expect(h.sent).toEqual([{ webContentsId: 2, target: { id: "agent-7" } }]);
  });

  it("restores the primary window on activation when no app-owned window is registered", async () => {
    const h = harness();

    await h.owner.restoreWhenActivated();

    expect(h.launches).toEqual([{ initialRoute: null, restoreWindowState: true, hidden: false }]);
  });

  it("shows the dashboard that waits hidden on activation, and opens none", async () => {
    const h = harness();
    await h.owner.openPrimary({ hidden: true });

    await h.owner.restoreWhenActivated();

    // The Dock is a way in like the others: the window that waits is shown, not a second one.
    expect(h.launches).toHaveLength(1);
    expect(h.told.get(1)).toEqual({ visible: true, shown: 1, focused: 1, minimized: false });
  });

  it("opens one window on activation when none is left, and the rule finds it on screen", async () => {
    const h = harness();
    await h.owner.openPrimary();
    h.close(1);

    await h.owner.restoreWhenActivated();

    // The restore runs first and the rule of the empty screen finds its window, on screen already:
    // run side by side, each saw none and the Dock opened two.
    expect(h.launches).toHaveLength(2);
    expect(h.told.get(2)).toEqual({ visible: true, shown: 0, focused: 0, minimized: false });
  });

  it("creates a primary window instead of routing into a popup-only session", async () => {
    const h = harness();
    const popup = h.addUnownedWindow(99);
    h.setFocused(popup);

    await h.owner.openOrFocusNavigation({ id: "agent-3" });

    expect(h.launches).toEqual([
      { initialRoute: "/agent/agent-3", restoreWindowState: true, hidden: false },
    ]);
    expect(h.sent).toEqual([]);
  });

  it("keeps primary and additional app-owned windows selectable", async () => {
    const h = harness();
    await h.owner.openPrimary();
    await h.owner.openAdditional();
    const popup = h.addUnownedWindow(99);
    h.setFocused(popup);

    await h.owner.openOrFocusNavigation({ id: "agent-4" });
    expect(h.sent).toEqual([{ webContentsId: 1, target: { id: "agent-4" } }]);

    h.setFocused(h.windows[1]);
    await h.owner.openOrFocusNavigation({ id: "agent-5" });
    expect(h.sent).toEqual([
      { webContentsId: 1, target: { id: "agent-4" } },
      { webContentsId: 2, target: { id: "agent-5" } },
    ]);

    await h.owner.restoreWhenActivated();
    expect(h.launches).toHaveLength(2);
  });

  it("ignores a non app-owned preferred window", async () => {
    const h = harness();
    await h.owner.openPrimary();
    const popup = h.addUnownedWindow(99);

    await h.owner.openOrFocusNavigation({ id: "agent-6" }, { preferredWindow: popup });

    expect(h.sent).toEqual([{ webContentsId: 1, target: { id: "agent-6" } }]);
  });

  it("opens the first window hidden when the launch asks for it, and the others shown", async () => {
    const h = harness();

    await h.owner.openPrimary({ hidden: true });
    await h.owner.openAdditional();

    expect(h.launches.map((launch) => launch.hidden)).toEqual([true, false]);
    expect(h.told.get(1)?.visible).toBe(false);
    expect(h.told.get(2)?.visible).toBe(true);
  });

  it("shows the window that waits on showDashboard, and opens one when none waits", async () => {
    const h = harness();
    await h.owner.openPrimary({ hidden: true });

    await h.owner.showDashboard();

    // The hidden window is the one shown and focused: no second window comes beside it.
    expect(h.told.get(1)).toEqual({ visible: true, shown: 1, focused: 1, minimized: false });
    expect(h.launches).toHaveLength(1);

    h.close(1);
    await h.owner.showDashboard();

    // No window is left: a primary one opens, shown like any other.
    expect(h.launches).toHaveLength(2);
    expect(h.launches[1]?.hidden).toBe(false);
    expect(h.told.get(2)?.visible).toBe(true);
  });

  it("shows the window that waits when nothing is on screen, and leaves a shown one alone", async () => {
    const h = harness();
    await h.owner.openPrimary({ hidden: true });

    expect(await h.owner.showDashboardWhenNoneVisible()).toBe(true);
    expect(h.told.get(1)).toEqual({ visible: true, shown: 1, focused: 1, minimized: false });

    // A dashboard already on screen is neither raised nor focused: the Slime was hidden while
    // the owner works in the dashboard, or the Dock was clicked beside it.
    expect(await h.owner.showDashboardWhenNoneVisible()).toBe(false);
    expect(h.told.get(1)).toEqual({ visible: true, shown: 1, focused: 1, minimized: false });

    h.close(1);
    expect(await h.owner.showDashboardWhenNoneVisible()).toBe(true);
    expect(h.launches).toHaveLength(2);
  });

  it("counts a minimized dashboard as absent from the screen, and restores it", async () => {
    const h = harness();
    await h.owner.openPrimary();
    h.told.get(1)!.minimized = true;

    expect(await h.owner.showDashboardWhenNoneVisible()).toBe(true);
    expect(h.told.get(1)).toEqual({ visible: true, shown: 1, focused: 1, minimized: false });
  });
});
