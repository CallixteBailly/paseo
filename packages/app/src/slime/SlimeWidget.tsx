import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import type { ViewStyle } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import type { AvatarPhraseLanguage } from "@getpaseo/protocol/slime/phrases";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useAppSettings } from "@/hooks/use-settings";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useRouteLocationSelector, useSubscribeRouteLocation } from "@/navigation/route-location";
import { useSlimeState } from "./use-slime-state";
import { SlimeAvatar } from "./SlimeAvatar";
import { SlimeSpeech } from "./SlimeSpeech";
import { SlimeQuickView } from "./SlimeQuickView";
import { bubbleSideOf } from "./slime-look";
import { SlimePhraseLife, type SlimeLifePhrase } from "./slime-life";
import { resolveSlimePhraseLanguage, speechLangOf } from "./slime-language";
import { useReadAloud, useSpokenShortcuts } from "./use-slime-audio";

/**
 * The floating Slime (spec 4.5): bottom right on a desktop, above the tab bar on a phone, hidden
 * when its setting is off. A press opens the quick view. On the surface of the floating window
 * (`/slime?surface=slime`) it renders alone and its body drags the window; a double press opens
 * the quick view there, whose panel never drags.
 */

export interface SlimeWidgetProps {
  /** The surface of the desktop floating window: alone, draggable, no position offset. */
  surface?: boolean;
}

const AVATAR_SIZE = 56;
/** The space a floating control keeps over the phone chrome, as the design system reserves it. */
const PHONE_CLEARANCE = 60;
const WAKE_MIN_MS = 16;
/** Two presses within this window are a double press: the quick view of the surface. */
const DOUBLE_PRESS_MS = 400;

/** True while the router shows the surface route of the floating window. */
export function useIsSlimeRoute(): boolean {
  return useRouteLocationSelector((location) => location.pathname === "/slime");
}

export function SlimeWidget({ surface = false }: SlimeWidgetProps) {
  const { t, i18n } = useTranslation();
  const { settings } = useAppSettings();
  const state = useSlimeState();
  const isCompactLayout = useIsCompactFormFactor();
  const insets = useSafeAreaInsets();
  const [quickViewOpen, setQuickViewOpen] = useState(false);
  const [phrase, setPhrase] = useState<SlimeLifePhrase | null>(null);
  const lang = resolveSlimePhraseLanguage(i18n.language);
  const speaker = useReadAloud(settings.slimeReadAloud, speechLangOf(i18n.language));
  useSpokenShortcuts(
    settings.slimeSpokenShortcuts,
    useCallback(() => speaker?.cancel(), [speaker]),
  );

  const isSurfaceRoute = useIsSlimeRoute();
  const toggleQuickView = useCallback(() => setQuickViewOpen((open) => !open), []);
  const closeQuickView = useCallback(() => setQuickViewOpen(false), []);

  // The mount in the root layout stands down on the surface route, whose file renders the widget
  // itself: two Slimes in one page would say the same thing twice.
  if (!surface && isSurfaceRoute) return null;
  // The setting hides the Slime of the main window; the floating window shows it whatever it says.
  if (!surface && !settings.slimeVisible) return null;

  return (
    <SlimeWidgetBody
      surface={surface}
      state={state}
      quickViewOpen={quickViewOpen}
      onToggleQuickView={toggleQuickView}
      onCloseQuickView={closeQuickView}
      setPhrase={setPhrase}
      phrase={phrase}
      lang={lang}
      isCompactLayout={isCompactLayout}
      insetsBottom={insets.bottom}
      openLabel={t("slime.widget.open")}
      testID="slime-widget"
    />
  );
}

interface SlimeWidgetBodyProps {
  surface: boolean;
  state: ReturnType<typeof useSlimeState>;
  quickViewOpen: boolean;
  onToggleQuickView: () => void;
  onCloseQuickView: () => void;
  setPhrase: (phrase: SlimeLifePhrase | null) => void;
  phrase: SlimeLifePhrase | null;
  lang: AvatarPhraseLanguage;
  isCompactLayout: boolean;
  insetsBottom: number;
  openLabel: string;
  testID?: string;
}

function SlimeWidgetBody({
  surface,
  state,
  quickViewOpen,
  onToggleQuickView,
  onCloseQuickView,
  setPhrase,
  phrase,
  lang,
  isCompactLayout,
  insetsBottom,
  openLabel,
  testID,
}: SlimeWidgetBodyProps) {
  // The quick view closes when the main window opens a page.
  useCloseOnNavigation(quickViewOpen, onCloseQuickView);
  // The phrase life: one phrase at each change of mood, then the ambient rhythm.
  usePhraseLife(state.mood, lang, setPhrase);
  // On the surface the body drags the window and a double press opens the quick view.
  const doublePress = useRef<number | null>(null);
  const onPressIn = useCallback(() => {
    if (!surface) return;
    const now = Date.now();
    const previous = doublePress.current;
    doublePress.current = now;
    if (previous !== null && now - previous <= DOUBLE_PRESS_MS) {
      doublePress.current = null;
      onToggleQuickView();
    }
  }, [surface, onToggleQuickView]);

  const side = surface ? ("beside" as const) : bubbleSideOf(state.ready ? 96 : 0);

  return (
    <View
      testID={testID}
      style={[styles.root, surface ? styles.surface : styles.placed(isCompactLayout, insetsBottom)]}
    >
      {phrase !== null ? (
        <View style={side === "above" ? styles.speechAbove : styles.speechBeside}>
          <SlimeSpeech text={phrase.text} side={side} testID="slime-speech" />
        </View>
      ) : null}
      <PressHighlight
        onPressIn={onPressIn}
        onPress={onToggleQuickView}
        accessibilityRole="button"
        accessibilityLabel={openLabel}
        style={styles.body}
      >
        <View style={surface ? SLIME_DRAG_STYLE : undefined}>
          <SlimeAvatar
            mood={state.mood}
            sessions={state.sessions}
            badge={state.badge}
            listening={state.mood === "listening"}
            size={AVATAR_SIZE}
            testID="slime-avatar"
          />
        </View>
      </PressHighlight>
      {quickViewOpen ? (
        <View style={[styles.quickView, SLIME_NO_DRAG_STYLE]}>
          <SlimeQuickView
            agents={state.agentInputs}
            routines={state.routines}
            onClose={onCloseQuickView}
          />
        </View>
      ) : null}
    </View>
  );
}

/** The drag region of the floating window's body, a web-only CSS property RN has no name for. */
const SLIME_DRAG_STYLE = {
  "-webkit-app-region": "drag",
} as unknown as ViewStyle;

/** The quick view never drags the floating window, whatever its body does. */
const SLIME_NO_DRAG_STYLE = {
  "-webkit-app-region": "no-drag",
} as unknown as ViewStyle;

/** Closes the quick view when the main window opens a page. */
function useCloseOnNavigation(open: boolean, onClose: () => void): void {
  const lastPath = useRef<string | null>(null);
  useSubscribeRouteLocation((location) => {
    if (lastPath.current === null) {
      lastPath.current = location.pathname;
      return;
    }
    if (location.pathname !== lastPath.current) {
      lastPath.current = location.pathname;
      if (open) onClose();
    }
  });
}

/** Runs the phrase life against the wall clock and keeps the phrase on screen while it lasts. */
function usePhraseLife(
  mood: ReturnType<typeof useSlimeState>["mood"],
  lang: AvatarPhraseLanguage,
  setPhrase: (phrase: SlimeLifePhrase | null) => void,
): void {
  const life = useMemo(() => new SlimePhraseLife({ lang, random: Math.random }), [lang]);
  useEffect(() => {
    const now = Date.now();
    life.onMood(mood, now);
    setPhrase(life.at(now));
    let timer: ReturnType<typeof setTimeout> | null = null;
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
      if (next === null || !Number.isFinite(next)) return;
      timer = setTimeout(
        () => {
          setPhrase(life.at(Date.now()));
          schedule();
        },
        Math.max(WAKE_MIN_MS, next - Date.now()),
      );
    };
    schedule();
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [life, mood, setPhrase]);
}

const styles = StyleSheet.create((theme) => ({
  root: {
    alignItems: "flex-end",
  },
  surface: {
    alignItems: "flex-end",
    padding: theme.spacing[2],
  },
  placed: (isCompactLayout: boolean, insetsBottom: number) => ({
    position: "absolute" as const,
    right: theme.spacing[4],
    bottom: insetsBottom + (isCompactLayout ? PHONE_CLEARANCE : theme.spacing[4]),
  }),
  body: {
    borderRadius: theme.borderRadius.full,
  },
  speechAbove: {
    position: "absolute" as const,
    bottom: AVATAR_SIZE + theme.spacing[2],
    right: theme.spacing[2],
  },
  speechBeside: {
    position: "absolute" as const,
    right: AVATAR_SIZE + theme.spacing[2],
    bottom: theme.spacing[3],
  },
  quickView: {
    position: "absolute" as const,
    right: 0,
    bottom: AVATAR_SIZE + theme.spacing[2],
    zIndex: 2,
  },
}));
