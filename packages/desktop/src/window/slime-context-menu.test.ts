import { describe, expect, it } from "vitest";

import {
  SLIME_COMMAND_EVENT,
  registerSlimeContextMenuIpc,
  slimeContextMenuItemsOf,
  slimeContextMenuSenderWindow,
  slimeContextMenuTemplateOf,
} from "./slime-context-menu";

const TEMPLATE = {
  entries: [
    { command: "talk", label: "Talk to the Slime" },
    { command: "open-window", label: "Open the window" },
    {
      command: "language",
      label: "Language",
      languages: [
        { language: "en", label: "English", checked: true },
        { language: "fr", label: "Français", checked: false },
      ],
    },
    { command: "sync-sessions", label: "Sync sessions" },
    { command: "hide", label: "Hide the Slime" },
  ],
} as const;

describe("slimeContextMenuTemplateOf", () => {
  it("reads the entries the renderer asked, in their order", () => {
    const template = slimeContextMenuTemplateOf(TEMPLATE);
    expect(template).toEqual(TEMPLATE);
    expect(template!.entries.map((entry) => entry.command)).toEqual([
      "talk",
      "open-window",
      "language",
      "sync-sessions",
      "hide",
    ]);
  });

  it("refuses what is not a template it can build a menu of", () => {
    expect(slimeContextMenuTemplateOf(null)).toBeNull();
    expect(slimeContextMenuTemplateOf("menu")).toBeNull();
    expect(slimeContextMenuTemplateOf({})).toBeNull();
    expect(slimeContextMenuTemplateOf({ entries: [] })).toBeNull();
    expect(slimeContextMenuTemplateOf({ entries: [{ label: "No command" }] })).toBeNull();
    expect(
      slimeContextMenuTemplateOf({ entries: [{ command: "chibi", label: "Chibi" }] }),
    ).toBeNull();
    expect(slimeContextMenuTemplateOf({ entries: [{ command: "talk", label: "" }] })).toBeNull();
    expect(
      slimeContextMenuTemplateOf({
        entries: [{ command: "language", label: "Language", languages: [] }],
      }),
    ).toBeNull();
    expect(
      slimeContextMenuTemplateOf({
        entries: [{ command: "language", label: "Language", languages: [{ language: "en" }] }],
      }),
    ).toBeNull();
  });
});

describe("slimeContextMenuItemsOf", () => {
  it("builds the entries in order, the languages as checkboxes marked on the current one", () => {
    const items = slimeContextMenuItemsOf(structuredClone(TEMPLATE), () => {});
    expect(items.map((item) => item.label)).toEqual([
      "Talk to the Slime",
      "Open the window",
      "Language",
      "Sync sessions",
      "Hide the Slime",
    ]);
    const language = items[2];
    const submenu = language.submenu as Array<{ label: string; type: string; checked: boolean }>;
    expect(submenu).toHaveLength(2);
    expect(submenu[0]).toMatchObject({ label: "English", type: "checkbox", checked: true });
    expect(submenu[1]).toMatchObject({ label: "Français", type: "checkbox", checked: false });
  });

  it("sends the command of the entry the owner chose", () => {
    const sent: Array<{ command: string; language?: string }> = [];
    const items = slimeContextMenuItemsOf(structuredClone(TEMPLATE), (command) =>
      sent.push(command),
    );
    (items[0]!.click as () => void)();
    (items[3]!.click as () => void)();
    (items[4]!.click as () => void)();
    const language = items[2]!.submenu as Array<{ click: () => void }>;
    language[1]!.click();
    expect(sent).toEqual([
      { command: "talk" },
      { command: "sync-sessions" },
      { command: "hide" },
      { command: "language", language: "fr" },
    ]);
  });
});

describe("registerSlimeContextMenuIpc", () => {
  class FakeIpc {
    private handler: ((event: unknown, ...args: unknown[]) => unknown) | null = null;

    public handle(
      channel: string,
      listener: (event: unknown, ...args: unknown[]) => unknown,
    ): void {
      this.handler = channel === "paseo:slime:context-menu" ? listener : this.handler;
    }

    /** Calls the registered handler like ipcRenderer.invoke would. */
    public async invoke(event: unknown, ...args: unknown[]): Promise<unknown> {
      if (!this.handler) {
        throw new Error("the context menu channel is not registered");
      }
      return await this.handler(event, ...args);
    }
  }

  it("pops the menu of the template over the window that asked", async () => {
    const ipc = new FakeIpc();
    const shown: string[] = [];
    const sent: Array<{ command: string; language?: string }> = [];
    registerSlimeContextMenuIpc({
      ipc,
      targetOf: () => ({
        send: (command) => sent.push(command),
        popup: (items) => {
          shown.push(items.map((item) => item.label).join(","));
          (items[2]!.submenu as Array<{ click: () => void }>)[1]!.click();
        },
      }),
    });

    expect(await ipc.invoke({ sender: { id: 7 } }, TEMPLATE)).toBe(true);

    expect(shown).toEqual([
      "Talk to the Slime,Open the window,Language,Sync sessions,Hide the Slime",
    ]);
    // The choice the popup reported went back to the renderer.
    expect(sent).toEqual([{ command: "language", language: "fr" }]);
  });

  it("refuses a template it cannot read and a sender it has no window for", async () => {
    const ipc = new FakeIpc();
    let shown = 0;
    registerSlimeContextMenuIpc({
      ipc,
      targetOf: (sender) =>
        (sender as { gone?: boolean }).gone === true
          ? null
          : {
              send: () => {},
              popup: () => {
                shown += 1;
              },
            },
    });

    expect(
      await ipc.invoke({ sender: {} }, { entries: [{ command: "nope", label: "Nope" }] }),
    ).toBe(false);
    expect(await ipc.invoke({ sender: { gone: true } }, TEMPLATE)).toBe(false);
    expect(shown).toBe(0);
    expect(await ipc.invoke({ sender: {} }, TEMPLATE)).toBe(true);
    expect(shown).toBe(1);
  });

  it("names the event the command travels on", () => {
    expect(SLIME_COMMAND_EVENT).toBe("paseo:event:slime-command");
  });
});

describe("slimeContextMenuSenderWindow", () => {
  const slimeWindow = {
    webContents: { id: 7 },
    isDestroyed: () => false,
  };

  it("accepts the renderer of the one window the manager built, and nothing else", () => {
    expect(slimeContextMenuSenderWindow(slimeWindow, slimeWindow.webContents)).toBe(slimeWindow);
    // A main window's renderer, a foreign page on the channel, garbage: all refused.
    expect(slimeContextMenuSenderWindow(slimeWindow, { id: 8 })).toBeNull();
    expect(slimeContextMenuSenderWindow(slimeWindow, undefined)).toBeNull();
    expect(slimeContextMenuSenderWindow(slimeWindow, null)).toBeNull();
  });

  it("answers null for a destroyed window or for none kept at all", () => {
    expect(slimeContextMenuSenderWindow(null, slimeWindow.webContents)).toBeNull();
    expect(
      slimeContextMenuSenderWindow(
        { webContents: slimeWindow.webContents, isDestroyed: () => true },
        slimeWindow.webContents,
      ),
    ).toBeNull();
  });
});
