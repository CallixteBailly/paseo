import { Menu, ipcMain } from "electron";
import type { BaseWindow, MenuItemConstructorOptions } from "electron";

/**
 * The native menu of the Slime, on a right click of the figure: the renderer sends a template of
 * entries (its labels, worded in the language of the app), the main process builds an Electron
 * menu of it and pops it up over the floating window, and the entry the owner chose comes back
 * to the renderer as a `slime-command` event. The Chibi and Animation entries join when the
 * avatars exist: the template carries entries, so they are one entry away.
 */

/** What an entry of the menu does, as the command event carries it back. */
export type SlimeContextMenuCommandId = "talk" | "open-window" | "sync-sessions" | "hide";

/** What the renderer received when an entry was chosen. */
export type SlimeContextMenuCommand =
  | { command: SlimeContextMenuCommandId }
  | { command: "language"; language: string };

/** A language entry of the Language submenu, marked when it is the language of the app. */
export interface SlimeContextMenuLanguage {
  language: string;
  label: string;
  checked: boolean;
}

/** One entry of the template: a command, or the submenu of the languages. */
export type SlimeContextMenuEntry =
  | { command: SlimeContextMenuCommandId; label: string }
  | { command: "language"; label: string; languages: SlimeContextMenuLanguage[] };

export interface SlimeContextMenuTemplate {
  entries: SlimeContextMenuEntry[];
}

/** The event the renderer receives when an entry of the menu was chosen. */
export const SLIME_COMMAND_EVENT = "paseo:event:slime-command";

const MAX_ENTRIES = 32;
const MAX_LANGUAGES = 32;
const MAX_LABEL_LENGTH = 128;
const COMMAND_IDS = new Set<string>(["talk", "open-window", "sync-sessions", "hide"]);

function labelOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_LABEL_LENGTH
    ? value
    : null;
}

function languageOf(value: unknown): SlimeContextMenuLanguage | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const language = labelOf(record.language);
  const label = labelOf(record.label);
  if (!language || !label) {
    return null;
  }
  return { language, label, checked: record.checked === true };
}

/**
 * The template the renderer sent, or null for anything else: the entries in the order they were
 * asked, each a command or the submenu of the languages. A template that cannot be read builds
 * no menu at all.
 */
export function slimeContextMenuTemplateOf(input: unknown): SlimeContextMenuTemplate | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const rawEntries = (input as { entries?: unknown }).entries;
  if (!Array.isArray(rawEntries) || rawEntries.length === 0 || rawEntries.length > MAX_ENTRIES) {
    return null;
  }
  const entries: SlimeContextMenuEntry[] = [];
  for (const raw of rawEntries) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return null;
    }
    const record = raw as Record<string, unknown>;
    const label = labelOf(record.label);
    if (!label) {
      return null;
    }
    if (record.command === "language") {
      if (
        !Array.isArray(record.languages) ||
        record.languages.length === 0 ||
        record.languages.length > MAX_LANGUAGES
      ) {
        return null;
      }
      const languages: SlimeContextMenuLanguage[] = [];
      for (const rawLanguage of record.languages) {
        const language = languageOf(rawLanguage);
        if (!language) {
          return null;
        }
        languages.push(language);
      }
      entries.push({ command: "language", label, languages });
      continue;
    }
    if (typeof record.command === "string" && COMMAND_IDS.has(record.command)) {
      entries.push({ command: record.command as SlimeContextMenuCommandId, label });
      continue;
    }
    return null;
  }
  return { entries };
}

/**
 * The Electron items of a template, in its order: a command entry is a plain item, the languages
 * are a submenu of checkboxes marked on the language of the app. `send` receives the command of
 * the entry the owner chose. Pure over Electron's own types, so a test reads it without a menu.
 */
export function slimeContextMenuItemsOf(
  template: SlimeContextMenuTemplate,
  send: (command: SlimeContextMenuCommand) => void,
): MenuItemConstructorOptions[] {
  return template.entries.map((entry): MenuItemConstructorOptions => {
    if (entry.command !== "language") {
      return {
        label: entry.label,
        click: () => {
          send({ command: entry.command });
        },
      };
    }
    return {
      label: entry.label,
      submenu: entry.languages.map(
        (language): MenuItemConstructorOptions => ({
          label: language.label,
          type: "checkbox",
          checked: language.checked,
          click: () => {
            send({ command: "language", language: language.language });
          },
        }),
      ),
    };
  });
}

/** Builds the Electron menu of the items and pops it up over the window. */
export function popupSlimeContextMenu(
  items: MenuItemConstructorOptions[],
  window: BaseWindow,
): void {
  Menu.buildFromTemplate(items).popup({ window });
}

/** The window a menu is asked over: it takes the items, and answers the chosen command. */
export interface SlimeContextMenuTarget {
  send: (command: SlimeContextMenuCommand) => void;
  popup: (items: MenuItemConstructorOptions[]) => void;
}

/**
 * The window a sender of the menu channel may address: only the renderer of the one window the
 * Slime manager built (the caller keeps it from `onWindowCreated`) is accepted, so a main
 * window, a gone renderer or a foreign page on the channel builds no menu and commands nothing.
 * Null for any sender that is not that window's own renderer.
 */
export function slimeContextMenuSenderWindow<
  W extends { webContents: unknown; isDestroyed(): boolean },
>(window: W | null, sender: unknown): W | null {
  if (!window || window.isDestroyed()) {
    return null;
  }
  return sender === window.webContents ? window : null;
}

/**
 * Answers `paseo:slime:context-menu`: the template is read, the menu is built and popped up over
 * the window that asked, and the chosen entry goes back to its renderer as an event. A template
 * that cannot be read builds nothing, and the answer says so.
 */
export function registerSlimeContextMenuIpc(options: {
  ipc?: {
    handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
  };
  /** The target of the sender, or null when the sender is gone or is not a Slime window. */
  targetOf: (sender: unknown) => SlimeContextMenuTarget | null;
}): void {
  const ipc = options.ipc ?? ipcMain;
  ipc.handle("paseo:slime:context-menu", (event, template: unknown) => {
    const parsed = slimeContextMenuTemplateOf(template);
    if (!parsed) {
      return false;
    }
    const target = options.targetOf((event as { sender?: unknown }).sender);
    if (!target) {
      return false;
    }
    target.popup(slimeContextMenuItemsOf(parsed, target.send));
    return true;
  });
}
