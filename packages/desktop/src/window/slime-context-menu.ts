import { Menu, ipcMain } from "electron";
import type { BaseWindow, MenuItemConstructorOptions } from "electron";
import { AVATAR_IDS, avatarClipsOf } from "@getpaseo/protocol/slime/chibis";

/**
 * The native menu of the Slime, on a right click of the figure: the renderer sends a template of
 * entries (its labels, worded in the language of the app), the main process builds an Electron
 * menu of it and pops it up over the floating window, and the entry the owner chose comes back
 * to the renderer as a `slime-command` event. The Chibi and Animation entries are submenus of the
 * avatars: the choice of the one worn, and the clips it can be asked to play. The main process
 * reads the registry of the avatars itself, so it accepts only an avatar of the registry and only
 * the clips of the avatar worn.
 */

/** What an entry of the menu does, as the command event carries it back. */
export type SlimeContextMenuCommandId = "talk" | "open-window" | "sync-sessions" | "hide";

/** What the renderer received when an entry was chosen. */
export type SlimeContextMenuCommand =
  | { command: SlimeContextMenuCommandId }
  | { command: "language"; language: string }
  | { command: "chibi"; avatar: string }
  | { command: "animation"; clip: string };

/** A language entry of the Language submenu, marked when it is the language of the app. */
export interface SlimeContextMenuLanguage {
  language: string;
  label: string;
  checked: boolean;
}

/** One choice of the Chibi or of the Animation submenu: an avatar, or a clip of the one worn. */
export interface SlimeContextMenuChoice {
  id: string;
  label: string;
  /** True on the avatar worn; always false for a clip. */
  checked: boolean;
}

/** One entry of the template: a command, or the submenu of the languages, of the avatars or of
 * the clips of the avatar worn. */
export type SlimeContextMenuEntry =
  | { command: SlimeContextMenuCommandId; label: string }
  | { command: "language"; label: string; languages: SlimeContextMenuLanguage[] }
  | { command: "chibi"; label: string; avatars: SlimeContextMenuChoice[] }
  | { command: "animation"; label: string; clips: SlimeContextMenuChoice[] };

export interface SlimeContextMenuTemplate {
  entries: SlimeContextMenuEntry[];
}

/** The event the renderer receives when an entry of the menu was chosen. */
export const SLIME_COMMAND_EVENT = "paseo:event:slime-command";

const MAX_ENTRIES = 32;
const MAX_LANGUAGES = 32;
const MAX_CHOICES = 32;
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

/** A choice of the Chibi or of the Animation submenu, or null for anything else. A choice of
 * Chibi carries the mark of the avatar worn; a clip never does. */
function choiceOf(value: unknown, markable: boolean): SlimeContextMenuChoice | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const id = labelOf(record.id);
  const label = labelOf(record.label);
  if (!id || !label) {
    return null;
  }
  return { id, label, checked: markable ? record.checked === true : false };
}

/** A submenu of choices, bounded as the submenu of the languages is, or null for anything else. */
function choicesOf(value: unknown, markable: boolean): SlimeContextMenuChoice[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CHOICES) {
    return null;
  }
  const choices: SlimeContextMenuChoice[] = [];
  for (const raw of value) {
    const choice = choiceOf(raw, markable);
    if (!choice) {
      return null;
    }
    choices.push(choice);
  }
  return choices;
}

/** The entry of the Language submenu, or null for anything else. */
function languageSubmenuEntryOf(
  record: Record<string, unknown>,
  label: string,
): SlimeContextMenuEntry | null {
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
  return { command: "language", label, languages };
}

/** True when every id of the array names an avatar of the registry. */
function avatarsKnown(choices: readonly SlimeContextMenuChoice[]): boolean {
  return choices.every((choice) => (AVATAR_IDS as readonly string[]).includes(choice.id));
}

/** True when every clip is one the avatar named can be asked to play. */
function clipsOfAvatar(choices: readonly SlimeContextMenuChoice[], avatar: string): boolean {
  const every = new Set(avatarClipsOf(avatar).map((clip) => clip.clip));
  return choices.every((choice) => every.has(choice.id));
}

/** The entry of one of the submenus of the avatars, or null for anything else. The avatars must
 * all be of the registry; a clip never carries the mark. */
function avatarSubmenuEntryOf(
  command: "chibi" | "animation",
  record: Record<string, unknown>,
  label: string,
): SlimeContextMenuEntry | null {
  const markable = command === "chibi";
  const choices = choicesOf(markable ? record.avatars : record.clips, markable);
  if (!choices) {
    return null;
  }
  if (markable && !avatarsKnown(choices)) {
    return null;
  }
  return markable
    ? { command: "chibi", label, avatars: choices }
    : { command: "animation", label, clips: choices };
}

/** True when the clips of the Animation submenu are all ones the avatar the Chibi submenu marks
 * can play. The two submenus travel together, so a template without the mark cannot vouch for
 * its clips, and a template without an Animation submenu has nothing to vouch for. One submenu
 * of each kind at most, and one avatar worn at most: a second submenu of a kind would build a
 * menu whose items answer for entries the reader never read, and a second mark leaves the avatar
 * worn ambiguous. */
function clipsMatchWornAvatar(entries: readonly SlimeContextMenuEntry[]): boolean {
  const chibis = entries.filter(
    (entry): entry is Extract<SlimeContextMenuEntry, { command: "chibi" }> =>
      entry.command === "chibi",
  );
  const animations = entries.filter(
    (entry): entry is Extract<SlimeContextMenuEntry, { command: "animation" }> =>
      entry.command === "animation",
  );
  if (chibis.length > 1 || animations.length > 1) {
    return false;
  }
  const animation = animations[0];
  if (animation === undefined) {
    return true;
  }
  const worn = (chibis[0]?.avatars ?? []).filter((avatar) => avatar.checked);
  return worn.length === 1 && clipsOfAvatar(animation.clips, worn[0]!.id);
}

/**
 * The template the renderer sent, or null for anything else: the entries in the order they were
 * asked, each a command or one of the submenus (the languages, the avatars, the clips of the
 * avatar worn). The avatars must all be of the registry; the clips must all be ones the avatar
 * worn (the choice the Chibi submenu marks) can play, so the Animation submenu never offers a
 * clip of another avatar. A template that cannot be read builds no menu at all.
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
      const entry = languageSubmenuEntryOf(record, label);
      if (entry === null) {
        return null;
      }
      entries.push(entry);
      continue;
    }
    if (record.command === "chibi" || record.command === "animation") {
      const entry = avatarSubmenuEntryOf(record.command, record, label);
      if (entry === null) {
        return null;
      }
      entries.push(entry);
      continue;
    }
    if (typeof record.command === "string" && COMMAND_IDS.has(record.command)) {
      entries.push({ command: record.command as SlimeContextMenuCommandId, label });
      continue;
    }
    return null;
  }
  if (!clipsMatchWornAvatar(entries)) {
    return null;
  }
  return { entries };
}

/**
 * The Electron items of a template, in its order: a command entry is a plain item; the languages
 * are a submenu of checkboxes marked on the language of the app; the avatars are a submenu of
 * checkboxes marked on the one worn; the clips are a submenu of plain items, one played on
 * demand. `send` receives the command of the entry the owner chose. Pure over Electron's own
 * types, so a test reads it without a menu.
 */
export function slimeContextMenuItemsOf(
  template: SlimeContextMenuTemplate,
  send: (command: SlimeContextMenuCommand) => void,
): MenuItemConstructorOptions[] {
  return template.entries.map((entry): MenuItemConstructorOptions => {
    if (entry.command === "language") {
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
    }
    if (entry.command === "chibi") {
      return {
        label: entry.label,
        submenu: entry.avatars.map(
          (avatar): MenuItemConstructorOptions => ({
            label: avatar.label,
            type: "checkbox",
            checked: avatar.checked,
            click: () => {
              send({ command: "chibi", avatar: avatar.id });
            },
          }),
        ),
      };
    }
    if (entry.command === "animation") {
      return {
        label: entry.label,
        submenu: entry.clips.map(
          (clip): MenuItemConstructorOptions => ({
            label: clip.label,
            click: () => {
              send({ command: "animation", clip: clip.id });
            },
          }),
        ),
      };
    }
    return {
      label: entry.label,
      click: () => {
        send({ command: entry.command });
      },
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
