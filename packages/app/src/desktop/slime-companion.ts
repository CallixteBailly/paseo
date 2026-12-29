import type {
  DesktopHostBridge,
  DesktopSlimeContextMenuCommand,
  DesktopSlimeContextMenuTemplate,
} from "@/desktop/host";

/**
 * The hand of the companion: the part of the Slime bridge the surface of the floating window
 * alone uses, the drag of the figure, the clicks that pass through the empty parts and the
 * native menu of the right click. Every method is optional: an older desktop shell (one without
 * the hand) keeps the behaviour it had.
 */
// COMPAT(slimeCompanion): added in v0.23.0, remove gate after 2027-06-27.

/** The desktop event that carries the entry of the native menu the owner chose. */
export const SLIME_COMMAND_EVENT = "slime-command";

/** The command carried by the event; null when the payload is not one. */
export function slimeCommandOf(payload: unknown): DesktopSlimeContextMenuCommand | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const command = (payload as { command?: unknown }).command;
  if (
    command === "talk" ||
    command === "open-window" ||
    command === "sync-sessions" ||
    command === "hide"
  ) {
    return { command };
  }
  if (command === "language") {
    const language = (payload as { language?: unknown }).language;
    return typeof language === "string" ? { command: "language", language } : null;
  }
  if (command === "chibi") {
    const avatar = (payload as { avatar?: unknown }).avatar;
    return typeof avatar === "string" ? { command: "chibi", avatar } : null;
  }
  if (command === "animation") {
    const clip = (payload as { clip?: unknown }).clip;
    return typeof clip === "string" ? { command: "animation", clip } : null;
  }
  return null;
}

/** The hand of the companion, as a shell that carries it answers it. */
export interface SlimeCompanionBridge {
  dragBegin: (point: { x: number; y: number }) => Promise<boolean>;
  dragMove: (point: { x: number; y: number }) => Promise<boolean>;
  dragEnd: () => Promise<boolean>;
  setIgnoreMouseEvents: (ignore: boolean) => Promise<boolean>;
  contextMenu: (template: DesktopSlimeContextMenuTemplate) => Promise<boolean>;
  /** Sizes the open drawer again for the content the renderer measured. */
  drawerHeight?: (contentHeight: number) => Promise<boolean>;
  /**
   * The native menu of this shell carries the two submenus of the avatars: the renderer sends
   * them only when this flag stands. False or absent under an older shell, which keeps the menu
   * it had.
   */
  // COMPAT(slimeMenuClips): added in v0.23.0, remove gate after 2027-06-27.
  menuClips?: boolean;
}

/**
 * The part of the bridge the hand needs, or null when this shell does not carry the hand: no
 * shell at all, an older one, or one of another platform.
 */
export function slimeCompanionOf(host: DesktopHostBridge | null): SlimeCompanionBridge | null {
  const slime = host?.slime;
  if (
    typeof slime?.dragBegin !== "function" ||
    typeof slime.dragMove !== "function" ||
    typeof slime.dragEnd !== "function" ||
    typeof slime.setIgnoreMouseEvents !== "function" ||
    typeof slime.contextMenu !== "function"
  ) {
    return null;
  }
  return slime as SlimeCompanionBridge;
}

/**
 * The template of the native menu: the entries in their order, worded in the language
 * of the app, and the languages with the current one marked. A label of null leaves
 * its entry out (Talk, while no host is connected to talk to). The Chibi and Animation submenus
 * join between the languages and the sync when the shell declares them (`menuClips`, the flag of
 * the capability): the avatars, the one worn marked, and the clips of the avatar worn. Without
 * the flag the menu is the one the older shells had.
 */
export function slimeSurfaceMenuTemplateOf(input: {
  labels: {
    talk: string | null;
    openWindow: string;
    language: string;
    chibi: string;
    animation: string;
    syncSessions: string;
    hide: string;
  };
  languages: Array<{ language: string; label: string }>;
  activeLanguage: string;
  /** The flag the shell declares for the two submenus of the avatars. */
  menuClips?: boolean;
  /** The avatars of the registry, in its order, with their names. */
  avatars?: Array<{ id: string; label: string }>;
  /** The avatar worn, marked in the Chibi submenu. */
  activeAvatar?: string;
  /** The clips the avatar worn can be asked to play. */
  animations?: Array<{ id: string; label: string }>;
}): DesktopSlimeContextMenuTemplate {
  const entries: DesktopSlimeContextMenuTemplate["entries"] = [];
  if (input.labels.talk !== null) {
    entries.push({ command: "talk", label: input.labels.talk });
  }
  entries.push(
    { command: "open-window", label: input.labels.openWindow },
    {
      command: "language",
      label: input.labels.language,
      languages: input.languages.map((language) => ({
        ...language,
        checked: language.language === input.activeLanguage,
      })),
    },
  );
  // COMPAT(slimeMenuClips): added in v0.23.0, remove gate after 2027-06-27. An older shell
  // without the flag keeps the menu it had. Each submenu stands on its own list: the Chibi one
  // is built when there are avatars to list, the Animation one right after it when there are
  // clips to play. An empty list takes its own submenu out alone, never the whole menu, and a
  // shell that refuses an empty submenu never sees one.
  if (input.menuClips === true && input.avatars && input.avatars.length > 0) {
    entries.push({
      command: "chibi",
      label: input.labels.chibi,
      avatars: input.avatars.map((avatar) => ({
        ...avatar,
        checked: avatar.id === input.activeAvatar,
      })),
    });
  }
  if (input.menuClips === true && input.animations && input.animations.length > 0) {
    entries.push({ command: "animation", label: input.labels.animation, clips: input.animations });
  }
  entries.push(
    { command: "sync-sessions", label: input.labels.syncSessions },
    { command: "hide", label: input.labels.hide },
  );
  return { entries };
}
