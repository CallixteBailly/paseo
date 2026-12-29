import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { AvatarPhraseLanguage } from "@getpaseo/protocol/slime/phrases";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";
import { LANGUAGE_OPTIONS, nativeLanguageName, parseAppLanguage } from "@/i18n/locales";
import type { SupportedLocale } from "@/i18n/locales";
import { getDesktopHost } from "@/desktop/host";
import type { DesktopSlimeContextMenuCommand } from "@/desktop/host";
import {
  SLIME_COMMAND_EVENT,
  slimeCommandOf,
  slimeCompanionOf,
  slimeSurfaceMenuTemplateOf,
} from "@/desktop/slime-companion";
import { useAppSettings } from "@/hooks/use-settings";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { dictationStore, type DictationTarget } from "@/dictation";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SlimeAvatar } from "./SlimeAvatar";
import { SlimeSpeech } from "./SlimeSpeech";
import { SlimeQuickView, SLIME_COMPOSER_DRAFT_KEY } from "./SlimeQuickView";
import { SlimeStatusLine } from "./slime-status-line";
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
 * The stage of the floating Slime (spec: the companion of the model): the figure in its square of
 * 128 at the bottom, the line of status above it, the phrase bubble over the line, and the drawer
 * of the quick view above everything while it stands open. The hand lives here too: a drag of the
 * figure moves the window with the pointer, a click opens or closes the drawer, a double click
 * speaks to it (the dictation of its composer), a right click opens its native menu, and the
 * empty parts of the window let the clicks reach what is behind.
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

export interface SlimeSurfaceStageProps {
  state: SlimeHookState;
  lang: AvatarPhraseLanguage;
  quickViewOpen: boolean;
  onToggleQuickView: () => void;
  onCloseQuickView: () => void;
  openLabel: string;
}

export function SlimeSurfaceStage({
  state,
  lang,
  quickViewOpen,
  onToggleQuickView,
  onCloseQuickView,
  openLabel,
}: SlimeSurfaceStageProps) {
  const { t, i18n } = useTranslation();
  const { updateSettings } = useAppSettings();
  const hosts = useHosts();
  const [hovered, setHovered] = useState(false);
  const [phrase, setPhrase] = useState<SlimeLifePhrase | null>(null);
  const [figureRoomAbove, setFigureRoomAbove] = useState<number | null>(null);

  const figureRef = useRef<View>(null);
  const statusRef = useRef<View>(null);
  const bubbleRef = useRef<View>(null);
  const panelRef = useRef<View>(null);

  const serverId = hosts[0]?.serverId;
  const dictationTarget = useMemo<DictationTarget | null>(
    () =>
      serverId === undefined
        ? null
        : { key: SLIME_COMPOSER_DRAFT_KEY, sendsTo: SLIME_COMPOSER_DRAFT_KEY, open: null },
    [serverId],
  );

  /** Starts or stops the dictation of the composer of the quick view. */
  const toggleDictation = useCallback(() => {
    const target = dictationTarget;
    if (target === null || serverId === undefined) {
      return;
    }
    const status =
      dictationStore.getState().sessionsByTargetKey[SLIME_COMPOSER_DRAFT_KEY]?.status.kind;
    if (status === "recording" || status === "paused" || status === "uploading") {
      void dictationStore.cancel(SLIME_COMPOSER_DRAFT_KEY).catch(() => undefined);
      return;
    }
    void dictationStore.start({ target, serverId, muteOutput: true }).catch(() => undefined);
  }, [dictationTarget, serverId]);

  /** What a chosen entry of the native menu does. */
  const applyMenuCommand = useCallback(
    (command: DesktopSlimeContextMenuCommand) => {
      const host = getDesktopHost();
      switch (command.command) {
        case "talk":
          toggleDictation();
          return;
        case "open-window":
          void Promise.resolve(host?.window?.openNew?.()).catch(() => undefined);
          return;
        case "sync-sessions":
          // The hosts are asked again: every connection is probed now.
          getHostRuntimeStore().ensureConnectedAll({ verify: true });
          return;
        case "hide":
          void Promise.resolve(host?.slime?.toggle?.()).catch(() => undefined);
          return;
        case "language": {
          const language = parseAppLanguage(command.language);
          if (language !== null && language !== "system") {
            updateSettings({ language });
          }
          return;
        }
      }
    },
    [toggleDictation, updateSettings],
  );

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
    const template = slimeSurfaceMenuTemplateOf({
      labels: {
        talk: t("slime.surface.menu.talk"),
        openWindow: t("slime.surface.menu.openWindow"),
        language: t("slime.surface.menu.language"),
        syncSessions: t("slime.surface.menu.syncSessions"),
        hide: t("slime.surface.menu.hide"),
      },
      languages,
      activeLanguage: String(i18n.language),
    });
    void bridge.contextMenu(template).catch(() => undefined);
  }, [t, i18n.language]);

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
          toggleDictation();
          return;
      }
    },
    [onToggleQuickView, toggleDictation],
  );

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
    const machine = new SlimePointerMachine(clock, onPointerAction);
    const press = (event: PointerEvent) => {
      if (event.button !== 0) {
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
    const menu = (event: Event) => {
      event.preventDefault();
      openMenu();
    };
    element.addEventListener(POINTER_EVENT_NAMES.press, press);
    element.addEventListener(POINTER_EVENT_NAMES.move, move);
    element.addEventListener(POINTER_EVENT_NAMES.release, release);
    element.addEventListener(POINTER_EVENT_NAMES.leave, leave);
    element.addEventListener(POINTER_EVENT_NAMES.contextMenu, menu);
    return () => {
      element.removeEventListener(POINTER_EVENT_NAMES.press, press);
      element.removeEventListener(POINTER_EVENT_NAMES.move, move);
      element.removeEventListener(POINTER_EVENT_NAMES.release, release);
      element.removeEventListener(POINTER_EVENT_NAMES.leave, leave);
      element.removeEventListener(POINTER_EVENT_NAMES.contextMenu, menu);
    };
  }, [onPointerAction, openMenu]);

  // The empty parts of the window let the clicks through; over the figure, the bubble or the
  // line of status the window takes them back. While the drawer is open it takes every click.
  useEffect(() => {
    const bridge = slimeCompanionOf(getDesktopHost());
    if (!bridge) {
      return undefined;
    }
    if (quickViewOpen) {
      void bridge.setIgnoreMouseEvents(false).catch(() => undefined);
      return undefined;
    }
    let ignoring = false;
    const setIgnore = (next: boolean): void => {
      if (ignoring === next) {
        return;
      }
      ignoring = next;
      void bridge.setIgnoreMouseEvents(next).catch(() => undefined);
    };
    const rectCovers = (element: View | null, x: number, y: number): boolean => {
      if (!element) {
        return false;
      }
      const rect = (element as unknown as HTMLElement).getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    const onPointerMove = (event: PointerEvent): void => {
      const { clientX: x, clientY: y } = event;
      const over =
        rectCovers(figureRef.current, x, y) ||
        rectCovers(statusRef.current, x, y) ||
        rectCovers(bubbleRef.current, x, y);
      setIgnore(!over);
      setHovered(rectCovers(figureRef.current, x, y));
    };
    document.addEventListener("pointermove", onPointerMove, true);
    return () => {
      document.removeEventListener("pointermove", onPointerMove, true);
      setIgnore(false);
    };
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
  // and cuts it to the room the display leaves above the figure.
  useEffect(() => {
    if (!quickViewOpen) {
      return undefined;
    }
    const report = slimeCompanionOf(getDesktopHost())?.drawerHeight;
    if (typeof report !== "function") {
      return undefined;
    }
    const element = panelRef.current as unknown as HTMLElement | null;
    if (!element) {
      return undefined;
    }
    const measure = (): void => {
      const height = Math.max(element.offsetHeight, element.scrollHeight);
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
    return () => {
      observer.disconnect();
    };
  }, [quickViewOpen]);

  useSurfacePhrase(state.mood, lang, hovered, setPhrase);

  const placement = slimeBubblePlacementOf({
    roomAboveFigure: figureRoomAbove ?? Number.POSITIVE_INFINITY,
    stackHeight: SLIME_SURFACE_STACK_HEIGHT,
  });

  return (
    <View testID="slime-surface-stage" style={styles.root}>
      {phrase !== null && !quickViewOpen ? (
        <View
          ref={bubbleRef}
          style={[
            styles.bubbleSlot,
            placement === "above" ? styles.bubbleAbove : styles.bubbleBelow,
          ]}
        >
          <SlimeSpeech
            text={phrase.text}
            side="above"
            maxWidth={SLIME_SURFACE_SPEECH_MAX_WIDTH}
            testID="slime-speech"
          />
        </View>
      ) : null}
      {!quickViewOpen ? (
        <View
          ref={statusRef}
          style={[styles.statusSlot, placement === "above" ? styles.statusLow : styles.statusHigh]}
        >
          <SlimeStatusLine state={state} testID="slime-status-line" />
        </View>
      ) : null}
      <View ref={figureRef} testID="slime-figure" style={styles.figureSlot}>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={openLabel}
          style={styles.figurePress}
        >
          <SlimeAvatar
            mood={state.mood}
            sessions={state.sessions}
            badge={state.badge}
            listening={state.mood === "listening"}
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
 * while the pointer rests on the figure, unless a phrase of an event (a change of mood) came.
 */
function useSurfacePhrase(
  mood: SlimeMood,
  lang: AvatarPhraseLanguage,
  hovered: boolean,
  setPhrase: (phrase: SlimeLifePhrase | null) => void,
): void {
  const life = useMemo(() => new SlimePhraseLife({ lang, random: Math.random }), [lang]);
  const hoveredRef = useRef(hovered);
  hoveredRef.current = hovered;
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
        // The pointer rests on the figure: only a phrase of an event is said.
        setPhrase(hoveredRef.current && !moodChangedRef.current ? null : current);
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
