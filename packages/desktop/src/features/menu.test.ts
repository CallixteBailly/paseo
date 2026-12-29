import { describe, expect, it } from "vitest";
import {
  buildApplicationMenuTemplate,
  createSlimeMenuActions,
  type SlimeMenuActions,
  refreshApplicationMenu,
  reloadActiveBrowserOrWindow,
  runEditCommand,
} from "./menu.js";

it.runIf(process.platform !== "darwin")("keeps the Window > Close action without Ctrl+W", () => {
  const template = buildApplicationMenuTemplate({ onNewWindow: () => {} }, false);
  const windowMenu = template.find((item) => item.label === "Window");
  const closeItem = windowMenu?.submenu?.find((item) => item.role === "close");

  expect(closeItem).toMatchObject({ role: "close", accelerator: "", registerAccelerator: false });
});

class FakeWebContents {
  public readonly reloads: string[] = [];

  public constructor(public readonly id: number) {}

  public isLoadingMainFrame(): boolean {
    return false;
  }

  public stop(): void {
    this.reloads.push("stop");
  }

  public reload(): void {
    this.reloads.push("reload");
  }

  public reloadIgnoringCache(): void {
    this.reloads.push("force-reload");
  }
}

class BrowserReloads {
  public readonly firstWindow = { webContents: new FakeWebContents(101) };
  public readonly secondWindow = { webContents: new FakeWebContents(202) };
  public readonly firstBrowser = new FakeWebContents(11);
  public readonly secondBrowser = new FakeWebContents(22);
  public readonly resolvedHostWindowIds: number[] = [];

  public activeBrowserForHostWindow(hostWebContentsId: number): FakeWebContents | null {
    this.resolvedHostWindowIds.push(hostWebContentsId);
    return hostWebContentsId === 101 ? this.firstBrowser : this.secondBrowser;
  }
}

describe("reloadActiveBrowserOrWindow", () => {
  it("reloads only the active browser belonging to the supplied window", () => {
    const browserReloads = new BrowserReloads();

    reloadActiveBrowserOrWindow({
      win: browserReloads.firstWindow,
      getActiveBrowserContentsForHostWindow:
        browserReloads.activeBrowserForHostWindow.bind(browserReloads),
    });

    expect(browserReloads.resolvedHostWindowIds).toEqual([101]);
    expect(browserReloads.firstBrowser.reloads).toEqual(["reload"]);
    expect(browserReloads.secondBrowser.reloads).toEqual([]);
    expect(browserReloads.firstWindow.webContents.reloads).toEqual([]);
  });

  it("force reloads only the active browser belonging to the supplied window", () => {
    const browserReloads = new BrowserReloads();

    reloadActiveBrowserOrWindow({
      win: browserReloads.secondWindow,
      getActiveBrowserContentsForHostWindow:
        browserReloads.activeBrowserForHostWindow.bind(browserReloads),
      ignoreCache: true,
    });

    expect(browserReloads.resolvedHostWindowIds).toEqual([202]);
    expect(browserReloads.firstBrowser.reloads).toEqual([]);
    expect(browserReloads.secondBrowser.reloads).toEqual(["force-reload"]);
    expect(browserReloads.secondWindow.webContents.reloads).toEqual([]);
  });
});

describe("runEditCommand", () => {
  class FakeContents {
    public readonly edits: string[] = [];

    public constructor(public readonly id: number) {}

    public undo(): void {
      this.edits.push("undo");
    }

    public redo(): void {
      this.edits.push("redo");
    }
  }

  it("leaves Undo and Redo to the app when an editor in it takes the command", async () => {
    const host = new FakeContents(101);
    const asked: string[] = [];
    const askApp = (command: string) => {
      asked.push(command);
      return Promise.resolve(true);
    };

    await runEditCommand({ hostContents: host, focusedContents: host, command: "undo", askApp });
    await runEditCommand({ hostContents: host, focusedContents: null, command: "redo", askApp });

    expect(asked).toEqual(["undo", "redo"]);
    expect(host.edits).toEqual([]);
  });

  it("keeps Chromium's own command for a text field or frame the app does not take", async () => {
    const host = new FakeContents(101);

    await runEditCommand({
      hostContents: host,
      focusedContents: host,
      command: "undo",
      askApp: () => Promise.resolve(false),
    });

    expect(host.edits).toEqual(["undo"]);
  });

  it("undoes inside a browser page that has focus without asking the app", async () => {
    const host = new FakeContents(101);
    const page = new FakeContents(11);
    const asked: string[] = [];

    await runEditCommand({
      hostContents: host,
      focusedContents: page,
      command: "redo",
      askApp: (command) => {
        asked.push(command);
        return Promise.resolve(true);
      },
    });

    expect(page.edits).toEqual(["redo"]);
    expect(asked).toEqual([]);
  });

  it("offers Undo and Redo as menu items the app handles", () => {
    const template = buildApplicationMenuTemplate({ onNewWindow: () => {} }, false);
    const editMenu = template.find((item) => item.label === "Edit");
    const items = Array.isArray(editMenu?.submenu) ? editMenu.submenu : [];

    expect(items.slice(0, 2).map((item) => item.label)).toEqual(["Undo", "Redo"]);
  });
});

class FakeSlimeManager {
  public visible = false;
  public toggles = 0;

  public async toggle(): Promise<void> {
    this.visible = !this.visible;
    this.toggles += 1;
  }

  public get(): { visible: boolean; bounds: null } {
    return { visible: this.visible, bounds: null };
  }
}

function viewMenuItems(template: ReturnType<typeof buildApplicationMenuTemplate>) {
  const viewMenu = template.find((item) => item.label === "View");
  return Array.isArray(viewMenu?.submenu) ? viewMenu.submenu : [];
}

function slimeItemOf(actions: SlimeMenuActions | undefined) {
  const template = buildApplicationMenuTemplate({ onNewWindow: () => {}, slime: actions }, false);
  return viewMenuItems(template).find((item) => item.label === "Slime");
}

describe("the View menu Slime item", () => {
  it("has Slime, checked when the window is shown", () => {
    const shown = new FakeSlimeManager();
    shown.visible = true;
    const hidden = new FakeSlimeManager();

    const checkedItem = slimeItemOf(
      createSlimeMenuActions({ manager: shown, settings: fakeSettingsStore() }),
    );
    const uncheckedItem = slimeItemOf(
      createSlimeMenuActions({ manager: hidden, settings: fakeSettingsStore() }),
    );

    expect(checkedItem).toMatchObject({ type: "checkbox", id: "toggleSlime", checked: true });
    expect(uncheckedItem).toMatchObject({ type: "checkbox", id: "toggleSlime", checked: false });
  });

  it("toggled, writes the setting and the window", async () => {
    const manager = new FakeSlimeManager();
    const patches: unknown[] = [];
    const actions = createSlimeMenuActions({
      manager,
      settings: {
        patch: async (patch: unknown) => {
          patches.push(patch);
          return {};
        },
      },
    });
    const item = slimeItemOf(actions);
    expect(actions.isChecked()).toBe(false);

    await actions.onToggle();

    expect(manager.toggles).toBe(1);
    expect(patches).toEqual([{ slime: { visible: true } }]);
    expect(actions.isChecked()).toBe(true);

    await actions.onToggle();

    expect(patches).toEqual([{ slime: { visible: true } }, { slime: { visible: false } }]);
    expect(actions.isChecked()).toBe(false);
    expect(item).toBeDefined();
  });

  it("toggled to hidden, hands the screen over once", async () => {
    const manager = new FakeSlimeManager();
    manager.visible = true;
    const handovers: number[] = [];
    const actions = createSlimeMenuActions({
      manager,
      settings: fakeSettingsStore(),
      onHidden: async () => {
        handovers.push(1);
      },
    });

    // Shown, then hidden: the dashboard may have to take the screen, since the Slime left it.
    await actions.onToggle();
    expect(handovers).toHaveLength(1);

    // Hidden, then shown: the Slime comes back, nothing is handed over.
    await actions.onToggle();
    expect(handovers).toHaveLength(1);
  });

  it("rebuilds nothing and does not throw before the menu is set up", () => {
    expect(() => refreshApplicationMenu()).not.toThrow();
  });

  it("reaches the toggle from the menu item click", async () => {
    let pendingResolve: (() => void) | null = null;
    let toggled = false;
    const actions: SlimeMenuActions = {
      isChecked: () => toggled,
      onToggle: () =>
        new Promise<void>((resolve) => {
          pendingResolve = () => {
            toggled = true;
            resolve();
          };
        }),
    };
    const item = slimeItemOf(actions);

    item?.click?.(undefined, undefined);
    pendingResolve?.();

    await Promise.resolve();
    expect(toggled).toBe(true);
  });
});

function fakeSettingsStore(): { patch: (patch: unknown) => Promise<unknown> } {
  return {
    patch: async () => ({}),
  };
}
