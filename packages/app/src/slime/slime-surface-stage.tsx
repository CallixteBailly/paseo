import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import {
  AVATAR_IDS,
  AVATAR_ZOOM_SECONDS,
  avatarClipsOf,
  avatarSpecOf,
  clipSecondsOf,
  type AvatarId,
} from "@getpaseo/protocol/slime/chibis";
import type { AvatarPhraseLanguage } from "@getpaseo/protocol/slime/phrases";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";
import { LANGUAGE_OPTIONS, nativeLanguageName, parseAppLanguage } from "@/i18n/locales";
import type { SupportedLocale } from "@/i18n/locales";
import { getDesktopHost } from "@/desktop/host";
import type { DesktopSlimeContextMenuCommand } from "@/desktop/host";
import { SLIME_VISIBILITY_EVENT } from "@/desktop/slime";
import {
  SLIME_COMMAND_EVENT,
  slimeCommandOf,
  slimeCompanionOf,
  slimeSurfaceMenuTemplateOf,
} from "@/desktop/slime-companion";
import { useAppSettings } from "@/hooks/use-settings";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SlimeAvatar, useReduceMotion } from "./SlimeAvatar";
import { SlimeSpeech } from "./SlimeSpeech";
import { SlimeQuickView } from "./SlimeQuickView";
import { SlimeStatusLine } from "./slime-status-line";
import { slimeTalk } from "./assistant/talk";
import { slimeBubblePlacementOf } from "./slime-bubble-placement";
import { SlimePhraseLife, type SlimeLifePhrase } from "./slime-life";
import type { SlimeHookState } from "./use-slime-state";
import {
  SlimePointerMachine,
  type SlimePointerAction,
  type SlimePointerClock,
} from "./slime-pointer";
import {
  SLIME_SURFACE_BUBBLE_RESERVED_HEIGHT,
  SLIME_SURFACE_FIGURE_SIZE,
  SLIME_SURFACE_GAP,
  SLIME_SURFACE_PAD,
  SLIME_SURFACE_SPEECH_MAX_WIDTH,
  SLIME_SURFACE_STACK_HEIGHT,
  SLIME_SURFACE_STATUS_HEIGHT,
} from "./slime-surface-geometry";

/**
 * The stage of the floating Slime: the figure in its square of
 * 128 at the bottom, the line of status above it while no host is connected, the phrase bubble
 * over the line (over the head of the figure once a host answers), and the drawer of the quick
 * view above everything while it stands open. The window paints nothing else: what stands on the
 * desk is what this stage draws. The hand lives here too: a drag of the figure moves the window
 * with the pointer, a click opens or closes the drawer, a double click speaks to it (the
 * dictation of its composer), a right click opens its native menu, and the empty parts of the
 * window let the clicks reach what is behind.
 */

export { SLIME_SURFACE_SPEECH_MAX_WIDTH };

/** The names of the events the machine is fed with, as the DOM names them. */
const POINTER_EVENT_NAMES = {
  press: "pointerdown",
  move: "pointermove",
  release: "pointerup",
  leave: "pointerleave",
  contextMenu: "contextmenu",
} as const;

const WAKE_MIN_MS = 16;

/**
 * How close to a focus a key or a press of the pointer must stand for the focus to be its doing:
 * a focus that arrives later came from elsewhere.
 */
const FOCUS_INPUT_WINDOW_MS = 300;

export interface SlimeSurfaceStageProps {
  state: SlimeHookState;
  lang: AvatarPhraseLanguage;
  /** The avatar the owner chose, from the settings; the Slime itself when absent. */
  avatar?: AvatarId;
  /** Reads whether a reply is being read aloud right now: the ambient phrases wait then. */
  readReplyReading?: () => boolean;
  quickViewOpen: boolean;
  onToggleQuickView: () => void;
  onCloseQuickView: () => void;
  openLabel: string;
}

export function SlimeSurfaceStage({
  state,
  lang,
  avatar = "slime",
  readReplyReading = () => false,
  quickViewOpen,
  onToggleQuickView,
  onCloseQuickView,
  openLabel,
}: SlimeSurfaceStageProps) {
  const { t, i18n } = useTranslation();
  const { updateSettings } = useAppSettings();
  const hosts = useHosts();
  const reduceMotion = useReduceMotion();
  const [hovered, setHovered] = useState(false);
  const [phrase, setPhrase] = useState<SlimeLifePhrase | null>(null);
  const [figureRoomAbove, setFigureRoomAbove] = useState<number | null>(null);
  /**
   * The clip the Animation menu asked for, the avatar that wore it when it was asked, and when it
   * began; null while none is asked. The avatar travels with the clip: the one the stage shows now
   * decides whether the clip still belongs to the figure.
   */
  const [animation, setAnimation] = useState<{
    clip: string;
    avatar: AvatarId;
    startedAt: number;
  } | null>(null);

  const figureRef = useRef<View>(null);
  const statusRef = useRef<View>(null);
  const bubbleRef = useRef<View>(null);
  const panelRef = useRef<View>(null);

  const hasHost = hosts.length > 0;

  /**
   * Toggles a talk to the Slime in the press mode: the shortcut of the machine, the double press
   * of the figure and the entry of its menu. A press while a talk runs never leaves the
   * microphone open behind the owner's back: one that listens ends, one already confirming (the
   * final still on its way) cancels. With no host connected there is nobody to talk to, and the
   * order does nothing.
   */
  const toggleTalk = useCallback(() => {
    const id = hosts[0]?.serverId;
    if (id === undefined) {
      return;
    }
    const talk = slimeTalk();
    const talkPhase = talk.getState();
    if (talkPhase !== "idle") {
      if (talkPhase === "ending") {
        talk.cancelTalk();
      } else {
        talk.endTalk();
      }
      return;
    }
    talk.startTalk({ serverId: id, hold: false });
  }, [hosts]);

  /** What a chosen entry of the native menu does. */
  const applyMenuCommand = useCallback(
    (command: DesktopSlimeContextMenuCommand) => {
      const host = getDesktopHost();
      switch (command.command) {
        case "talk":
          toggleTalk();
          return;
        case "open-window":
          // The dashboard that waits hidden since the launch is shown before another window
          // opens; a shell without the way in opens one, as it always did.
          if (typeof host?.window?.showDashboard === "function") {
            void host.window.showDashboard().catch(() => undefined);
            return;
          }
          void Promise.resolve(host?.window?.openNew?.()).catch(() => undefined);
          return;
        case "sync-sessions":
          // The hosts are asked again: every connection is probed now.
          getHostRuntimeStore().ensureConnectedAll({ verify: true });
          return;
        case "hide": {
          // Hide sets the state to hidden, it never flips it: a Slime already hidden stays
          // hidden. A shell without the read keeps the toggle it had.
          const slime = getDesktopHost()?.slime;
          void Promise.resolve(slime?.get?.())
            .then((snapshot) => {
              if (snapshot && typeof snapshot === "object" && !snapshot.visible) {
                return;
              }
              return Promise.resolve(slime?.toggle?.());
            })
            .catch(() => undefined);
          return;
        }
        case "language": {
          const language = parseAppLanguage(command.language);
          if (language !== null && language !== "system") {
            updateSettings({ language });
          }
          return;
        }
        case "chibi": {
          // The name is read through the registry, so an unknown one falls back to the Slime.
          // The setting is saved: every Slime follows it, the gallery of the settings included.
          setAnimation(null);
          void Promise.resolve(updateSettings({ slimeAvatar: avatarSpecOf(command.avatar) })).catch(
            () => undefined,
          );
          return;
        }
        case "animation": {
          // Only a clip the avatar worn can play: a template left open across a change of avatar
          // may still carry the clips of the one before. A clip asked while one plays replaces
          // it; the figure comes back to its mood when it is over.
          if (!avatarClipsOf(avatar).some((clip) => clip.clip === command.clip)) {
            return;
          }
          setAnimation({ clip: command.clip, avatar, startedAt: Date.now() });
          return;
        }
      }
    },
    [toggleTalk, updateSettings, avatar],
  );

  // The talk of the whole machine: the shortcut of the desktop fires while the companion is
  // shown, wherever the owner works, and this renderer owns the talk of its window.
  useEffect(() => {
    const listen = getDesktopHost()?.slime?.onTalk;
    if (typeof listen !== "function") {
      return undefined;
    }
    let current = true;
    const subscription = listen(() => {
      if (current) {
        toggleTalk();
      }
    });
    return () => {
      current = false;
      void Promise.resolve(subscription)
        .then((unlisten) => unlisten?.())
        .catch(() => undefined);
    };
  }, [toggleTalk]);

  // The clip the menu asked for lasts a run of its sheet (or of its gesture) and the zoom back to
  // the sheet of the mood: once both are over the animation is taken back, so the figure receives
  // the gestures of its life again, the reactions to a mood and the lone ones.
  useEffect(() => {
    if (animation === null) {
      return undefined;
    }
    const wait = clipSecondsOf(avatar, animation.clip) * 1000 + AVATAR_ZOOM_SECONDS * 1000;
    const timer = setTimeout(() => {
      setAnimation(null);
    }, wait);
    return () => {
      clearTimeout(timer);
    };
  }, [animation, avatar]);

  // The commands of the native menu come back here as events of the bridge.
  useEffect(() => {
    const listen = getDesktopHost()?.events?.on;
    if (typeof listen !== "function") {
      return undefined;
    }
    let current = true;
    const subscription = listen(SLIME_COMMAND_EVENT, (payload: unknown) => {
      const command = slimeCommandOf(payload);
      if (current && command !== null) {
        applyMenuCommand(command);
      }
    });
    return () => {
      current = false;
      void Promise.resolve(subscription)
        .then((unlisten) => unlisten?.())
        .catch(() => undefined);
    };
  }, [applyMenuCommand]);

  /** The native menu of the right click, built from the words of the app. */
  const openMenu = useCallback(() => {
    const bridge = slimeCompanionOf(getDesktopHost());
    if (!bridge) {
      return;
    }
    const languages = LANGUAGE_OPTIONS.flatMap((option) =>
      option.value === "system"
        ? []
        : [
            {
              language: option.value,
              label: nativeLanguageName(option.value as SupportedLocale),
            },
          ],
    );
    // COMPAT(slimeMenuClips): added in v0.23.0, remove gate after 2027-06-27. The two submenus
    // of the avatars travel only to a shell that declared them: an older one keeps the menu it
    // had. Under Reduce Motion the figure rests and plays no clip, so the clips are not offered;
    // the Chibi submenu keeps its place, since a choice of chibi changes the setting and plays
    // nothing.
    const menuClips = bridge.menuClips === true;
    // Talk needs a host to talk to: without one the entry is not offered. The line carries the
    // shortcut of the machine, where the talk of the companion can be learned (the shell words
    // it for its platform).
    const talkBase = t("slime.quickView.talk");
    const talkShortcut = getDesktopHost()?.slime?.talkShortcut;
    const talkLabel = talkShortcut === undefined ? talkBase : `${talkBase} (${talkShortcut})`;
    const template = slimeSurfaceMenuTemplateOf({
      labels: {
        talk: hasHost ? talkLabel : null,
        openWindow: t("slime.surface.menu.openWindow"),
        language: t("slime.surface.menu.language"),
        chibi: t("slime.surface.menu.chibi"),
        animation: t("slime.surface.menu.animation"),
        syncSessions: t("slime.surface.menu.syncSessions"),
        hide: t("slime.surface.menu.hide"),
      },
      languages,
      activeLanguage: String(i18n.language),
      menuClips,
      avatars: menuClips
        ? AVATAR_IDS.map((id) => ({ id, label: t(`settings.slime.avatar.names.${id}`) }))
        : undefined,
      activeAvatar: avatar,
      animations:
        menuClips && !reduceMotion
          ? avatarClipsOf(avatar).map((clip) => ({
              id: clip.clip,
              label: t(`slime.surface.menu.clips.${clip.key}`),
            }))
          : undefined,
    });
    void bridge.contextMenu(template).catch(() => undefined);
  }, [t, i18n.language, hasHost, avatar, reduceMotion]);

  /** What the pointer machine asks: the hand of the window. */
  const onPointerAction = useCallback(
    (action: SlimePointerAction) => {
      const bridge = slimeCompanionOf(getDesktopHost());
      switch (action.kind) {
        case "drag-start":
          void bridge?.dragBegin?.({ x: action.x, y: action.y }).catch(() => undefined);
          return;
        case "drag-move":
          void bridge?.dragMove?.({ x: action.x, y: action.y }).catch(() => undefined);
          return;
        case "drag-end":
          void bridge?.dragEnd?.().catch(() => undefined);
          return;
        case "click":
          onToggleQuickView();
          return;
        case "double-click":
          toggleTalk();
          return;
      }
    },
    [onToggleQuickView, toggleTalk],
  );

  // What the machine asks is read through refs: the machine and its listeners are created once,
  // and a change of callbacks mid gesture does not rebuild the machine.
  const onPointerActionRef = useRef(onPointerAction);
  onPointerActionRef.current = onPointerAction;
  const openMenuRef = useRef(openMenu);
  openMenuRef.current = openMenu;

  // The machine of the pointer, fed by the events of the figure.
  useEffect(() => {
    const element = figureRef.current as unknown as HTMLElement | null;
    if (!element) {
      return undefined;
    }
    const clock: SlimePointerClock = {
      now: () => Date.now(),
      delay: (delayMs, fire) => {
        const timer = setTimeout(fire, delayMs);
        return () => clearTimeout(timer);
      },
    };
    const machine = new SlimePointerMachine(clock, (action) => onPointerActionRef.current(action));
    const press = (event: PointerEvent) => {
      // Only the primary pointer starts a click or a drag: a second finger (or pen) on the
      // figure is ignored from its press on.
      if (event.button !== 0 || !event.isPrimary) {
        return;
      }
      try {
        element.setPointerCapture?.(event.pointerId);
      } catch {
        // The pointer is gone; the machine stays where it is.
      }
      machine.handle({ kind: "press", x: event.clientX, y: event.clientY, button: event.button });
    };
    const move = (event: PointerEvent) => {
      machine.handle({ kind: "move", x: event.clientX, y: event.clientY });
    };
    const release = (event: PointerEvent) => {
      machine.handle({ kind: "release", x: event.clientX, y: event.clientY });
    };
    const leave = () => {
      machine.handle({ kind: "leave" });
    };
    const cancel = () => {
      // The system took the pointer back (a gesture of the shell, an exit of the window): the
      // machine is told the same as a leave.
      machine.handle({ kind: "leave" });
    };
    const menu = (event: Event) => {
      event.preventDefault();
      openMenuRef.current();
    };
    element.addEventListener(POINTER_EVENT_NAMES.press, press);
    element.addEventListener(POINTER_EVENT_NAMES.move, move);
    element.addEventListener(POINTER_EVENT_NAMES.release, release);
    element.addEventListener(POINTER_EVENT_NAMES.leave, leave);
    element.addEventListener("pointercancel", cancel);
    element.addEventListener(POINTER_EVENT_NAMES.contextMenu, menu);
    return () => {
      element.removeEventListener(POINTER_EVENT_NAMES.press, press);
      element.removeEventListener(POINTER_EVENT_NAMES.move, move);
      element.removeEventListener(POINTER_EVENT_NAMES.release, release);
      element.removeEventListener(POINTER_EVENT_NAMES.leave, leave);
      element.removeEventListener("pointercancel", cancel);
      element.removeEventListener(POINTER_EVENT_NAMES.contextMenu, menu);
      // No timer of a machine nobody reads fires later.
      machine.dispose();
    };
  }, []);

  // A window shown again (the entry of its menu, the Dock, a click on the tile of the app) takes
  // the keyboard focus, and hands it to the first control of its page, though no key was pressed:
  // the ring of the keyboard would then stand around the figure until the next click. A focus
  // that no key and no press of the pointer brought is given back at once; a Tab, or a press on
  // the figure, keeps the focus it brings.
  useEffect(() => {
    const element = figureRef.current as unknown as HTMLElement | null;
    if (!element) {
      return undefined;
    }
    let lastInputAt = Number.NEGATIVE_INFINITY;
    const noteInput = (): void => {
      lastInputAt = Date.now();
    };
    const onFocus = (event: FocusEvent): void => {
      const target = event.target;
      if (target instanceof HTMLElement && Date.now() - lastInputAt > FOCUS_INPUT_WINDOW_MS) {
        target.blur();
      }
    };
    document.addEventListener("keydown", noteInput, true);
    document.addEventListener("pointerdown", noteInput, true);
    element.addEventListener("focus", onFocus, true);
    return () => {
      document.removeEventListener("keydown", noteInput, true);
      document.removeEventListener("pointerdown", noteInput, true);
      element.removeEventListener("focus", onFocus, true);
    };
  }, []);

  // The empty parts of the window let the clicks through; over the figure, the bubble or the
  // line of status the window takes them back. While the drawer is open it takes every click.
  // The last place of the pointer is kept, so the capture is computed again when the drawer
  // closes, when the pointer leaves the document, and when the window shows or hides, without
  // waiting for a move that may never come.
  const quickViewOpenRef = useRef(quickViewOpen);
  quickViewOpenRef.current = quickViewOpen;
  const recomputeCaptureRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const host = getDesktopHost();
    const bridge = slimeCompanionOf(host);
    if (!bridge) {
      return undefined;
    }
    // Linux: the window never passes the clicks through there (the manager refuses it), so the
    // whole capture stays off: the window keeps its clicks and nothing asks it otherwise.
    if (host?.platform === "linux") {
      return undefined;
    }
    let ignoring = false;
    const lastPointer = { x: null as number | null, y: null as number | null };
    const setIgnore = (next: boolean): void => {
      if (ignoring === next) {
        return;
      }
      ignoring = next;
      void bridge.setIgnoreMouseEvents(next).catch(() => {
        // The call failed: the flag comes back, so the next move asks again.
        ignoring = false;
      });
    };
    const rectCovers = (element: View | null, x: number, y: number): boolean => {
      if (!element) {
        return false;
      }
      const rect = (element as unknown as HTMLElement).getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    const recompute = (): void => {
      if (quickViewOpenRef.current) {
        setIgnore(false);
        setHovered(false);
        return;
      }
      const { x, y } = lastPointer;
      if (x === null || y === null) {
        return;
      }
      const overFigure = rectCovers(figureRef.current, x, y);
      const over =
        overFigure || rectCovers(statusRef.current, x, y) || rectCovers(bubbleRef.current, x, y);
      setIgnore(!over);
      setHovered(overFigure);
    };
    recomputeCaptureRef.current = recompute;
    const onPointerMove = (event: PointerEvent): void => {
      lastPointer.x = event.clientX;
      lastPointer.y = event.clientY;
      recompute();
    };
    const onPointerLeave = (): void => {
      recompute();
    };
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerleave", onPointerLeave);
    const listen = host?.events?.on;
    const subscription =
      typeof listen === "function"
        ? listen(SLIME_VISIBILITY_EVENT, () => {
            recompute();
          })
        : undefined;
    return () => {
      recomputeCaptureRef.current = null;
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerleave", onPointerLeave);
      void Promise.resolve(subscription)
        .then((unlisten) => unlisten?.())
        .catch(() => undefined);
      setIgnore(false);
    };
  }, []);

  // The drawer opened or closed: the capture is computed again at once, from the state and the
  // last place of the pointer, so the window never keeps a pass-through that no longer holds.
  useEffect(() => {
    recomputeCaptureRef.current?.();
  }, [quickViewOpen]);

  // The square of the figure is measured against the top of the window: it decides where the
  // bubble stands. A ResizeObserver follows the window when it grows or shrinks.
  useEffect(() => {
    const element = figureRef.current as unknown as HTMLElement | null;
    if (!element) {
      return undefined;
    }
    const measure = (): void => {
      // The room the window leaves over the square of the figure: its offset from the top of the
      // positioned root, not from the viewport.
      setFigureRoomAbove(element.offsetTop);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    // The square never resizes: the window around it does.
    observer.observe(element.offsetParent ?? element);
    return () => {
      observer.disconnect();
    };
  }, []);

  // The drawer is sized by the content the renderer measured: the desktop adds its own chrome
  // and cuts it to the room the display leaves above the figure. The box itself is clamped by
  // the window, so the measure adds the room its scroll content lost: that sum is the height of
  // the content, whether the window clamps it or not, and it is reported again when the content
  // grows.
  useEffect(() => {
    if (!quickViewOpen) {
      return undefined;
    }
    const report = slimeCompanionOf(getDesktopHost())?.drawerHeight;
    // COMPAT(slimeCompanion): added in v0.23.0, remove gate after 2027-06-27. An older shell
    // without the drawer bridge keeps the size it had.
    if (typeof report !== "function") {
      return undefined;
    }
    const element = panelRef.current as unknown as HTMLElement | null;
    if (!element) {
      return undefined;
    }
    const scrollBoxOf = (): HTMLElement | null => {
      // The scroll box of the quick view: what its lists scroll in.
      const panel = element.firstElementChild;
      return panel instanceof HTMLElement && panel.firstElementChild instanceof HTMLElement
        ? panel.firstElementChild
        : null;
    };
    const measure = (): void => {
      const clamped = Math.max(element.offsetHeight, element.scrollHeight);
      const scrollBox = scrollBoxOf();
      const hidden = scrollBox ? scrollBox.scrollHeight - scrollBox.clientHeight : 0;
      const height = clamped + Math.max(0, hidden);
      if (height > 0) {
        void report(height).catch(() => undefined);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    // The content grows inside the scroll box, which the window may keep at a fixed size: the
    // inner container of the lists is observed too, so a growth is reported whatever the clamp.
    const scrollContent = scrollBoxOf()?.firstElementChild;
    if (scrollContent instanceof HTMLElement) {
      observer.observe(scrollContent);
    }
    return () => {
      observer.disconnect();
    };
  }, [quickViewOpen]);

  useSurfacePhrase(state.mood, lang, hovered, readReplyReading, setPhrase);

  const placement = slimeBubblePlacementOf({
    roomAboveFigure: figureRoomAbove ?? Number.POSITIVE_INFINITY,
    stackHeight: SLIME_SURFACE_STACK_HEIGHT,
  });
  // The line of status says what the figure cannot: that nobody answers. Once a host is connected
  // the figure alone stands on the desk (its face, its dots and its badge carry the rest), and the
  // bubble of a phrase comes right over its head.
  const statusShown = !hasHost;
  const bubbleAboveStatus = statusShown && placement === "above";

  return (
    <View testID="slime-surface-stage" style={styles.root}>
      {phrase !== null && !quickViewOpen ? (
        <View
          ref={bubbleRef}
          style={[styles.bubbleSlot, bubbleAboveStatus ? styles.bubbleAbove : styles.bubbleBelow]}
        >
          <SlimeSpeech
            text={phrase.text}
            side="above"
            maxWidth={SLIME_SURFACE_SPEECH_MAX_WIDTH}
            testID="slime-speech"
          />
        </View>
      ) : null}
      {statusShown && !quickViewOpen ? (
        <View
          ref={statusRef}
          style={[styles.statusSlot, placement === "above" ? styles.statusLow : styles.statusHigh]}
        >
          <SlimeStatusLine state={state} hasHost={hasHost} testID="slime-status-line" />
        </View>
      ) : null}
      <View ref={figureRef} testID="slime-figure" style={styles.figureSlot}>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={openLabel}
          style={styles.figurePress}
        >
          <SlimeAvatar
            avatar={avatar}
            mood={state.mood}
            sessions={state.sessions}
            badge={state.badge}
            listening={state.mood === "listening"}
            // A clip asked of the avatar that wore it is not one the next wears: the render that
            // changed the avatar already hands the figure nothing, not a frame of the sheet of
            // the avatar before.
            animation={animation !== null && animation.avatar === avatar ? animation : null}
            size={SLIME_SURFACE_FIGURE_SIZE}
            testID="slime-avatar"
          />
        </PressHighlight>
      </View>
      {quickViewOpen ? (
        <View style={styles.drawer}>
          <View ref={panelRef} style={styles.drawerContent}>
            <SlimeQuickView
              agents={state.agentInputs}
              routines={state.routines}
              surface
              onClose={onCloseQuickView}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The phrase life of the surface, on the wall clock, with the rule of the companion: no phrase
 * while the pointer rests on the figure nor while a reply is read aloud, unless a phrase of an
 * event (a change of mood) came.
 */
function useSurfacePhrase(
  mood: SlimeMood,
  lang: AvatarPhraseLanguage,
  hovered: boolean,
  readReplyReading: () => boolean,
  setPhrase: (phrase: SlimeLifePhrase | null) => void,
): void {
  const life = useMemo(() => new SlimePhraseLife({ lang, random: Math.random }), [lang]);
  const hoveredRef = useRef(hovered);
  hoveredRef.current = hovered;
  const readingRef = useRef(readReplyReading);
  readingRef.current = readReplyReading;
  const moodChangedRef = useRef(true);
  const lastSeenPhraseAtRef = useRef(0);

  useEffect(() => {
    const now = Date.now();
    life.onMood(mood, now);
    moodChangedRef.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const decide = (fresh: SlimeLifePhrase | null): void => {
      const current = fresh ?? life.current();
      if (current === null) {
        setPhrase(null);
      } else if (current.shownAt <= lastSeenPhraseAtRef.current) {
        // A phrase already on stays until its own end.
        setPhrase(current);
      } else {
        lastSeenPhraseAtRef.current = current.shownAt;
        // The pointer rests on the figure, or a reply is being read: only a phrase of an event is
        // said.
        const held = hoveredRef.current || readingRef.current();
        setPhrase(held && !moodChangedRef.current ? null : current);
        moodChangedRef.current = false;
      }
    };
    const schedule = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const shown = life.current();
      const due = life.dueAt();
      let next: number | null = due;
      if (shown !== null) {
        next = due === null ? shown.until : Math.min(shown.until, due);
      }
      if (next === null || !Number.isFinite(next)) {
        return;
      }
      timer = setTimeout(
        () => {
          decide(life.at(Date.now()));
          schedule();
        },
        Math.max(WAKE_MIN_MS, next - Date.now()),
      );
    };
    // The phrase the mount itself asked for, then the rhythm.
    decide(life.at(now));
    schedule();
    return () => {
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [life, mood, setPhrase]);
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flexGrow: 1,
    alignSelf: "stretch",
    alignItems: "flex-end",
    justifyContent: "flex-end",
    padding: SLIME_SURFACE_PAD,
  },
  figureSlot: {
    width: SLIME_SURFACE_FIGURE_SIZE,
    height: SLIME_SURFACE_FIGURE_SIZE,
    alignItems: "center",
    justifyContent: "flex-end",
  },
  figurePress: {
    borderRadius: theme.borderRadius.full,
  },
  statusSlot: {
    position: "absolute",
    right: SLIME_SURFACE_PAD,
  },
  statusLow: {
    bottom: SLIME_SURFACE_PAD + SLIME_SURFACE_FIGURE_SIZE + SLIME_SURFACE_GAP,
  },
  // The stack inverted: the line of status rises over the room the bubble keeps.
  statusHigh: {
    bottom:
      SLIME_SURFACE_PAD +
      SLIME_SURFACE_FIGURE_SIZE +
      SLIME_SURFACE_GAP +
      SLIME_SURFACE_BUBBLE_RESERVED_HEIGHT +
      SLIME_SURFACE_GAP,
  },
  bubbleSlot: {
    position: "absolute",
    right: SLIME_SURFACE_PAD,
    width: SLIME_SURFACE_FIGURE_SIZE,
    alignItems: "center",
    zIndex: 1,
  },
  bubbleAbove: {
    bottom:
      SLIME_SURFACE_PAD +
      SLIME_SURFACE_FIGURE_SIZE +
      SLIME_SURFACE_GAP +
      SLIME_SURFACE_STATUS_HEIGHT,
  },
  bubbleBelow: {
    bottom: SLIME_SURFACE_PAD + SLIME_SURFACE_FIGURE_SIZE + SLIME_SURFACE_GAP,
  },
  drawer: {
    position: "absolute",
    left: SLIME_SURFACE_PAD,
    right: SLIME_SURFACE_PAD,
    top: SLIME_SURFACE_PAD,
    bottom: SLIME_SURFACE_PAD + SLIME_SURFACE_FIGURE_SIZE + SLIME_SURFACE_GAP,
    zIndex: 2,
  },
  drawerContent: {
    flexShrink: 1,
    maxHeight: "100%",
  },
}));
