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

describe("the submenus of the avatars", () => {
  const CHIBI = {
    command: "chibi",
    label: "Chibi",
    avatars: [
      { id: "slime", label: "Slime", checked: true },
      { id: "cat", label: "Cat", checked: false },
    ],
  } as const;
  const ANIMATION = {
    command: "animation",
    label: "Animation",
    clips: [
      { id: "hop", label: "Hop" },
      { id: "cheer", label: "Cheer" },
    ],
  } as const;

  /** The template of the surface with the two submenus in their place. */
  function fullTemplate(): Record<string, unknown> {
    return {
      entries: [
        { command: "talk", label: "Talk to the Slime" },
        { command: "open-window", label: "Open the window" },
        {
          command: "language",
          label: "Language",
          languages: [{ language: "en", label: "English", checked: true }],
        },
        CHIBI,
        ANIMATION,
        { command: "sync-sessions", label: "Sync sessions" },
        { command: "hide", label: "Hide the Slime" },
      ],
    };
  }

  it("reads the two submenus in their place, the mark on the avatar worn", () => {
    const template = slimeContextMenuTemplateOf(fullTemplate());
    expect(template).not.toBeNull();
    expect(template!.entries.map((entry) => entry.command)).toEqual([
      "talk",
      "open-window",
      "language",
      "chibi",
      "animation",
      "sync-sessions",
      "hide",
    ]);
    expect(template!.entries[3]).toEqual(CHIBI);
    // A clip never carries the mark: the reader reads it as unchecked.
    expect(template!.entries[4]).toEqual({
      command: "animation",
      label: "Animation",
      clips: [
        { id: "hop", label: "Hop", checked: false },
        { id: "cheer", label: "Cheer", checked: false },
      ],
    });
  });

  it("accepts the clips of the avatar worn, a pack included", () => {
    const worn = {
      ...CHIBI,
      avatars: [
        { id: "sprout", label: "Sprout slime", checked: true },
        { id: "cat", label: "Cat", checked: false },
      ],
    };
    const template = slimeContextMenuTemplateOf({
      entries: [
        worn,
        {
          command: "animation",
          label: "Animation",
          clips: [
            { id: "leap", label: "Leap" },
            { id: "wiggle", label: "Wiggle" },
          ],
        },
      ],
    });
    expect(template).not.toBeNull();
  });

  it("accepts the Chibi submenu alone, without an Animation submenu, and builds its items", () => {
    // The shell that lists no clips (Reduce Motion rests the figure) sends the Chibi submenu
    // alone: no Animation submenu means nothing to vouch the clips against, and the menu stands.
    const template = slimeContextMenuTemplateOf({
      entries: [{ command: "chibi", label: "Chibi", avatars: [...CHIBI.avatars] }],
    });
    expect(template).not.toBeNull();
    const sent: Array<{ command: string; avatar?: string }> = [];
    const items = slimeContextMenuItemsOf(template!, (command) => sent.push(command));
    expect(items.map((item) => item.label)).toEqual(["Chibi"]);
    const submenu = items[0]!.submenu as Array<{
      label: string;
      type: string;
      checked: boolean;
      click: () => void;
    }>;
    expect(submenu[0]).toMatchObject({ label: "Slime", type: "checkbox", checked: true });
    submenu[1]!.click();
    expect(sent).toEqual([{ command: "chibi", avatar: "cat" }]);
  });

  it("refuses an avatar outside the registry", () => {
    expect(
      slimeContextMenuTemplateOf({
        entries: [
          {
            command: "chibi",
            label: "Chibi",
            avatars: [{ id: "dragon", label: "Dragon", checked: true }],
          },
        ],
      }),
    ).toBeNull();
  });

  it("refuses a clip of another avatar, and a template without an avatar worn", () => {
    // The sprout wears the mark: leap is one of its clips, so the template stands.
    // But the Slime wears it in CHIBI, and leap is no gesture of its body: refused.
    expect(
      slimeContextMenuTemplateOf({
        entries: [
          CHIBI,
          { command: "animation", label: "Animation", clips: [{ id: "leap", label: "Leap" }] },
        ],
      }),
    ).toBeNull();
    // No Chibi submenu beside it, so no avatar worn to read the clips against: refused.
    expect(
      slimeContextMenuTemplateOf({
        entries: [
          { command: "animation", label: "Animation", clips: [{ id: "hop", label: "Hop" }] },
        ],
      }),
    ).toBeNull();
    // No avatar marked as worn: refused too.
    expect(
      slimeContextMenuTemplateOf({
        entries: [
          {
            command: "chibi",
            label: "Chibi",
            avatars: [
              { id: "slime", label: "Slime", checked: false },
              { id: "cat", label: "Cat", checked: false },
            ],
          },
          {
            command: "animation",
            label: "Animation",
            clips: [{ id: "hop", label: "Hop" }],
          },
        ],
      }),
    ).toBeNull();
    // A second Chibi submenu would build items the reader never read: refused.
    expect(
      slimeContextMenuTemplateOf({
        entries: [
          CHIBI,
          {
            command: "chibi",
            label: "Chibi again",
            avatars: [{ id: "cat", label: "Cat", checked: false }],
          },
          {
            command: "animation",
            label: "Animation",
            clips: [{ id: "hop", label: "Hop" }],
          },
        ],
      }),
    ).toBeNull();
    // A second Animation submenu likewise: its clips would go out unvouched for.
    expect(
      slimeContextMenuTemplateOf({
        entries: [
          CHIBI,
          ANIMATION,
          {
            command: "animation",
            label: "Animation again",
            clips: [{ id: "wiggle", label: "Wiggle" }],
          },
        ],
      }),
    ).toBeNull();
    // Two avatars marked as worn leave the avatar worn ambiguous: refused.
    expect(
      slimeContextMenuTemplateOf({
        entries: [
          {
            command: "chibi",
            label: "Chibi",
            avatars: [
              { id: "slime", label: "Slime", checked: true },
              { id: "cat", label: "Cat", checked: true },
            ],
          },
          {
            command: "animation",
            label: "Animation",
            clips: [{ id: "hop", label: "Hop" }],
          },
        ],
      }),
    ).toBeNull();
  });

  it("refuses a label too long, too many entries and too many choices", () => {
    expect(
      slimeContextMenuTemplateOf({
        entries: [{ command: "chibi", label: "x".repeat(129), avatars: [...CHIBI.avatars] }],
      }),
    ).toBeNull();
    const crowd = Array.from({ length: 33 }, (_, index) => ({
      id: `avatar-${index}`,
      label: `A ${index}`,
      checked: false,
    }));
    expect(
      slimeContextMenuTemplateOf({
        entries: [{ command: "chibi", label: "Chibi", avatars: crowd }],
      }),
    ).toBeNull();
    const many = Array.from({ length: 33 }, () => ({ command: "hide", label: "Hide" }));
    expect(slimeContextMenuTemplateOf({ entries: many })).toBeNull();
  });

  it("builds the avatars as checkboxes marked on the one worn, and the clips as plain items", () => {
    const sent: Array<{ command: string; avatar?: string; clip?: string }> = [];
    const items = slimeContextMenuItemsOf(slimeContextMenuTemplateOf(fullTemplate())!, (command) =>
      sent.push(command),
    );
    expect(items.map((item) => item.label)).toEqual([
      "Talk to the Slime",
      "Open the window",
      "Language",
      "Chibi",
      "Animation",
      "Sync sessions",
      "Hide the Slime",
    ]);
    const chibiSubmenu = items[3]!.submenu as Array<{
      label: string;
      type: string;
      checked: boolean;
      click: () => void;
    }>;
    expect(chibiSubmenu[0]).toMatchObject({ label: "Slime", type: "checkbox", checked: true });
    expect(chibiSubmenu[1]).toMatchObject({ label: "Cat", type: "checkbox", checked: false });
    const animationSubmenu = items[4]!.submenu as Array<{ label: string; click: () => void }>;
    expect(animationSubmenu[0]).toMatchObject({ label: "Hop" });
    chibiSubmenu[1]!.click();
    animationSubmenu[0]!.click();
    expect(sent).toEqual([
      { command: "chibi", avatar: "cat" },
      { command: "animation", clip: "hop" },
    ]);
  });
});
