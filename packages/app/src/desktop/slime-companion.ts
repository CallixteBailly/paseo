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
 * its entry out (Talk, while no host is connected to talk to). The Chibi and Animation entries
 * join when the avatars exist: the template carries entries, so they are one entry away.
 */
export function slimeSurfaceMenuTemplateOf(input: {
  labels: {
    talk: string | null;
    openWindow: string;
    language: string;
    syncSessions: string;
    hide: string;
  };
  languages: Array<{ language: string; label: string }>;
  activeLanguage: string;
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
    { command: "sync-sessions", label: input.labels.syncSessions },
    { command: "hide", label: input.labels.hide },
  );
  return { entries };
}
