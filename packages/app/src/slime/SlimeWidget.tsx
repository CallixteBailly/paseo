import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { View } from "react-native";
import type { ViewStyle } from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import type { AvatarId } from "@getpaseo/protocol/slime/chibis";
import type { AvatarPhraseLanguage } from "@getpaseo/protocol/slime/phrases";
import { PressHighlight } from "@/components/ui/press-highlight";
import { getDesktopHost } from "@/desktop/host";
import { slimeCompanionOf } from "@/desktop/slime-companion";
import { useFloatingSlimeVisible, useIsSlimeVoiceWindow } from "@/desktop/slime";
import { useAppSettings } from "@/hooks/use-settings";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useVoiceOptional } from "@/contexts/voice-context";
import { useHosts } from "@/runtime/host-runtime";
import {
  useGetCurrentRouteLocation,
  useRouteLocationSelector,
  useSubscribeRouteLocation,
} from "@/navigation/route-location";
import { useSlimeState } from "./use-slime-state";
import { useSlimeHearing } from "./use-slime-hearing";
import { SlimeAvatar } from "./SlimeAvatar";
import { SlimeSpeech } from "./SlimeSpeech";
import { SlimeQuickView } from "./SlimeQuickView";
import { SlimeSurfaceStage } from "./slime-surface-stage";
import { bubbleSideOf } from "./slime-look";
import {
  SlimePhraseLife,
  type SlimeLifeGates,
  type SlimeLifePhrase,
  slimeWakeInMs,
} from "./slime-life";
import { resolveSlimePhraseLanguage, speechLangOf } from "./slime-language";
import { useSurfaceSettingsSync } from "./use-surface-settings";
import { useReadAloud, useSpokenShortcuts } from "./use-slime-audio";
import { slimeEarOwnerOf, useSlimeEar } from "./assistant/use-slime-ear";
import { useEnsureSlimeAssistant } from "./assistant/use-ensure-slime-assistant";
import { slimeReadingSpeaks, slimeVoiceMirrorStore, stopSlimeSpeech } from "./voice";

/**
 * The floating Slime (spec 4.5): bottom right on a desktop, above the tab bar on a phone, hidden
 * when its setting is off. A press opens the quick view. On the surface of the floating window
 * (`/slime?surface=slime`) it renders alone and its body drags the window; a double press opens
 * the quick view there, whose panel never drags. Every window that draws the Slime joins the
 * audience of the daemon and mirrors what it reads, the surface included, and whichever it names
 * speaker plays; the spoken shortcuts and the asking live in one main window only, the one that
 * carries the voice.
 */

export interface SlimeWidgetProps {
  /** The surface of the desktop floating window: alone, draggable, no position offset. */
  surface?: boolean;
  /** The quick view stands open at the mount (a command may open it before the widget draws). */
  quickViewOpenAtMount?: boolean;
}

const AVATAR_SIZE = 56;
/** The space a floating control keeps over the phone chrome, as the design system reserves it. */
const PHONE_CLEARANCE = 60;
const WAKE_MIN_MS = 16;
/** Two presses within this window are a double press: the quick view of the surface. */
const DOUBLE_PRESS_MS = 400;
/**
 * How often the surface of the floating window reads the schedules again: its window owns no
 * mutation, so a routine made in a main window reaches it only through this read. The projects
 * of the composer are read at each opening of the quick view instead.
 */
export const SLIME_SURFACE_REFETCH_MS = 15_000;
/**
 * The width the phrase bubble is folded at on the surface of the floating window: the twin of the
 * desktop `SLIME_BUBBLE_FOLD_WIDTH`. The surface places its bands from `slime-surface-geometry`.
 */
import { SLIME_SURFACE_SPEECH_MAX_WIDTH } from "./slime-surface-geometry";

export { SLIME_SURFACE_SPEECH_MAX_WIDTH };

/**
 * Whether this document is the surface of the floating window, read from its address: the
 * desktop opens that window on `/slime?surface=slime`. The router only learns the route after
 * its first render, and the surface must know before then that it paints nothing behind the
 * Slime.
 */
export function isSlimeSurfaceDocument(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return (
      window.location.pathname === "/slime" &&
      new URLSearchParams(window.location.search).get("surface") === "slime"
    );
  } catch {
    return false;
  }
}

/** True while the router shows the surface route of the floating window. */
export function useIsSlimeRoute(): boolean {
  const onRoute = useRouteLocationSelector((location) => location.pathname === "/slime");
  return onRoute || isSlimeSurfaceDocument();
}

export function SlimeWidget({ surface = false, quickViewOpenAtMount = false }: SlimeWidgetProps) {
  const { t, i18n } = useTranslation();
  // The window of the surface never saves the settings and reads them once per window, so the
  // avatar this hands to the figure would keep the choice of the last restart: the sync reads the
  // storage again when another window saves, and on a slow rhythm otherwise.
  useSurfaceSettingsSync(surface);
  const { settings } = useAppSettings();
  const isSurfaceRoute = useIsSlimeRoute();
  const floatingShown = useFloatingSlimeVisible();

  // The voice of the Slime lives while it is hidden: a spoken "show the Slime" must run when it
  // is hidden, and a spoken "hide the Slime" inside a longer order must keep the filter alive
  // until the final. On the desktop it is picked among the main windows only, so the companion
  // is never named the speaker; the surface runs its own shortcuts beside it, and two main
  // windows must never read the same reply aloud or run a shortcut twice. The filter of the
  // final transcript stays in every window that listens, so a dictation that started in the
  // voice window keeps its phrases stripped when the voice moves mid-dictation; only the
  // execution follows the voice, and the surface executes its own.
  const isVoiceWindow = useIsSlimeVoiceWindow();
  // Every window that draws the Slime learns the agent of its brain at the mount, whether its
  // quick view ever opens or not: a voice window that only reads the replies must know which
  // agent is the Slime's own. It asks again when the host changes, while nothing is known yet.
  const hosts = useHosts();
  useEnsureSlimeAssistant({ serverId: hosts[0]?.serverId });
  // The ear of the wake word runs in one window: the surface of the companion, or the window
  // that carries the voice when the companion is not shown. It starts and stops with the
  // switch, the host and that reason; it gives way by itself to a dictation elsewhere.
  useSlimeEar({
    owns: slimeEarOwnerOf({ surface, isSurfaceRoute, floatingShown, isVoiceWindow }),
    enabled: settings.slimeWakeWord,
    serverId: hosts[0]?.serverId,
  });
  // Every window that draws the Slime joins the audience of the daemon, the floating surface
  // included: each one mirrors the state of the reading and can be named the speaker. Only the
  // window that carries the voice asks. The mount of the root layout stands down on the surface
  // route, whose own widget sits in its window.
  const listens = !isSurfaceRoute || surface;
  // The spoken shortcuts run in every window that carries a microphone of the Slime: a main
  // window that carries the voice, and the surface of the floating window, which talks now (the
  // shortcut of the machine, the entries of its menu, the double press, the button of its
  // composer) and is never named the speaker.
  const hears = (surface || !isSurfaceRoute) && settings.slimeSpokenShortcuts;
  const voice = useVoiceOptional();
  const voiceActive =
    voice !== null &&
    (voice.isVoiceMode || (voice.phase !== "disabled" && voice.phase !== "stopping"));
  useReadAloud({
    mounted: listens,
    isVoiceWindow,
    asks: settings.slimeReadAloud && !voiceActive,
    lang: speechLangOf(i18n.language),
  });
  const stopSpeaking = useCallback(() => stopSlimeSpeech(), []);
  // The surface runs its shortcuts itself: the voice of the desktop is picked among the main
  // windows only, and the shell never names the companion the speaker.
  useSpokenShortcuts(hears, hears && (isVoiceWindow || surface), stopSpeaking);
  // Whether a reply is being read aloud right now, read at each ask of the phrase life: the
  // reading this window mirrors, whichever window plays it.
  const readReplyReading = useCallback(
    (): boolean => slimeReadingSpeaks(slimeVoiceMirrorStore.getState().reading.state),
    [],
  );

  // The mount in the root layout stands down on the surface route, whose file renders the widget
  // itself: two Slimes in one page would say the same thing twice. The setting hides the Slime of
  // the main window; the floating window shows it whatever it says. On the desktop, while that
  // floating window is shown, the main window draws none: one Slime on screen.
  if (!surface && (isSurfaceRoute || !settings.slimeVisible || floatingShown)) return null;

  return (
    <SlimeWidgetBody
      surface={surface}
      quickViewOpenAtMount={quickViewOpenAtMount}
      lang={resolveSlimePhraseLanguage(i18n.language)}
      openLabel={t("slime.widget.open")}
      avatar={settings.slimeAvatar}
      readReplyReading={readReplyReading}
      testID="slime-widget"
    />
  );
}

interface SlimeWidgetBodyProps {
  surface: boolean;
  quickViewOpenAtMount: boolean;
  lang: AvatarPhraseLanguage;
  openLabel: string;
  /** The avatar the owner chose, from the settings. */
  avatar: AvatarId;
  /** Reads whether a reply is being read aloud right now. */
  readReplyReading: () => boolean;
  testID?: string;
}

function SlimeWidgetBody({
  surface,
  quickViewOpenAtMount,
  lang,
  openLabel,
  avatar,
  readReplyReading,
  testID,
}: SlimeWidgetBodyProps) {
  // The stage of the companion carries its own phrase life and its own pointer machine; the
  // panel body keeps the one it always had. Without the companion bridge (an older shell) the
  // surface draws what it drew before this branch.
  const hasCompanion = useMemo(() => slimeCompanionOf(getDesktopHost()) !== null, []);
  if (surface && hasCompanion) {
    return (
      <SlimeWidgetStageSurface
        quickViewOpenAtMount={quickViewOpenAtMount}
        lang={lang}
        openLabel={openLabel}
        avatar={avatar}
        readReplyReading={readReplyReading}
      />
    );
  }
  return (
    <SlimeWidgetPanelBody
      surface={surface}
      quickViewOpenAtMount={quickViewOpenAtMount}
      lang={lang}
      openLabel={openLabel}
      avatar={avatar}
      readReplyReading={readReplyReading}
      testID={testID}
    />
  );
}

interface SlimeWidgetStageSurfaceProps {
  quickViewOpenAtMount: boolean;
  lang: AvatarPhraseLanguage;
  openLabel: string;
  /** The avatar the owner chose, from the settings. */
  avatar: AvatarId;
  /** Reads whether a reply is being read aloud right now. */
  readReplyReading: () => boolean;
}

/**
 * The surface of the floating window when the shell carries the companion: it renders the stage
 * and asks the bridge for the size of the drawer. It runs no phrase life of its own: the stage
 * says the phrases, and a second chain of timers here would be one nothing reads.
 */
function SlimeWidgetStageSurface({
  quickViewOpenAtMount,
  lang,
  openLabel,
  avatar,
  readReplyReading,
}: SlimeWidgetStageSurfaceProps) {
  // The surface reads the schedules again on an interval: its window hears no
  // mutation of its own, and a routine made in a main window must reach the
  // quick view and the dots of its avatar.
  const state = useSlimeState({ refetchIntervalMs: SLIME_SURFACE_REFETCH_MS });
  const floatingShown = useFloatingSlimeVisible();
  const [quickViewOpen, setQuickViewOpen] = useState(quickViewOpenAtMount);

  const toggleQuickView = useCallback(() => setQuickViewOpen((open) => !open), []);
  const closeQuickView = useCallback(() => setQuickViewOpen(false), []);
  // The quick view closes when the main window opens a page.
  useCloseOnNavigation(quickViewOpen, closeQuickView);
  // The floating window grows for the quick view and takes its size back
  // (ruling RE46): every change is asked of the bridge.
  useEffect(() => {
    const set = getDesktopHost()?.slime?.setQuickViewOpen;
    if (typeof set !== "function") return;
    void set(quickViewOpen).catch(() => undefined);
  }, [quickViewOpen]);
  // The surface hidden closes the quick view: the window shown again stands at its closed
  // size, as the manager shows it. Only a hide closes, not the absence of a shell.
  const wasSurfaceShown = useRef(floatingShown);
  useEffect(() => {
    const was = wasSurfaceShown.current;
    wasSurfaceShown.current = floatingShown;
    if (!floatingShown && was && quickViewOpen) {
      closeQuickView();
    }
  }, [floatingShown, quickViewOpen, closeQuickView]);

  // The stage of the companion: the figure in its square of 128, the line of
  // status, the bubble, the drawer and the hand live in `slime-surface-stage.tsx`; the figure
  // wears the avatar the owner chose, and the stage keeps quiet while a reply is read elsewhere.
  return (
    <SlimeSurfaceStage
      state={state}
      lang={lang}
      avatar={avatar}
      readReplyReading={readReplyReading}
      quickViewOpen={quickViewOpen}
      onToggleQuickView={toggleQuickView}
      onCloseQuickView={closeQuickView}
      openLabel={openLabel}
    />
  );
}

interface SlimeWidgetPanelBodyProps {
  surface: boolean;
  quickViewOpenAtMount: boolean;
  lang: AvatarPhraseLanguage;
  openLabel: string;
  /** The avatar the owner chose, from the settings. */
  avatar: AvatarId;
  /** Reads whether a reply is being read aloud right now. */
  readReplyReading: () => boolean;
  testID?: string;
}

/**
 * The Slime of a main window, and the surface of an older shell without the companion bridge:
 * the avatar of 56 with its phrase bubble, and on the surface the window that its body drags.
 */
function SlimeWidgetPanelBody({
  surface,
  quickViewOpenAtMount,
  lang,
  openLabel,
  avatar,
  readReplyReading,
  testID,
}: SlimeWidgetPanelBodyProps) {
  // The surface reads the schedules again on an interval: its window hears no
  // mutation of its own, and a routine made in a main window must reach the
  // quick view and the dots of its avatar.
  const state = useSlimeState({
    refetchIntervalMs: surface ? SLIME_SURFACE_REFETCH_MS : undefined,
  });
  const floatingShown = useFloatingSlimeVisible();
  const isCompactLayout = useIsCompactFormFactor();
  const insets = useSafeAreaInsets();
  const [quickViewOpen, setQuickViewOpen] = useState(quickViewOpenAtMount);
  const [phrase, setPhrase] = useState<SlimeLifePhrase | null>(null);

  const toggleQuickView = useCallback(() => setQuickViewOpen((open) => !open), []);
  const closeQuickView = useCallback(() => setQuickViewOpen(false), []);
  // The quick view closes when the main window opens a page.
  useCloseOnNavigation(quickViewOpen, closeQuickView);
  // On the surface the floating window grows for the quick view and takes its size back
  // (ruling RE46): every change is asked of the bridge, and nothing is asked in a main window,
  // whose quick view is a panel of its own page.
  useEffect(() => {
    if (!surface) return;
    const set = getDesktopHost()?.slime?.setQuickViewOpen;
    if (typeof set !== "function") return;
    void set(quickViewOpen).catch(() => undefined);
  }, [surface, quickViewOpen]);
  // The surface hidden closes the quick view: the window shown again stands at its closed
  // size, as the manager shows it. Only a hide closes, not the absence of a shell.
  const wasSurfaceShown = useRef(floatingShown);
  useEffect(() => {
    if (!surface) return;
    const was = wasSurfaceShown.current;
    wasSurfaceShown.current = floatingShown;
    if (!floatingShown && was && quickViewOpen) {
      closeQuickView();
    }
  }, [surface, floatingShown, quickViewOpen, closeQuickView]);

  // The phrase life: one phrase at each change of mood, then the ambient rhythm. It runs here
  // for the main window and for the surface of an older shell, never for the stage of the
  // companion, which says its own phrases. It keeps quiet while the quick view is open, while a
  // reply is read aloud, and while the pointer rests on it, except a phrase that answers an event.
  const quickViewRef = useRef(quickViewOpen);
  quickViewRef.current = quickViewOpen;
  const pointerRef = useRef(false);
  const readGates = useCallback(
    (): SlimeLifeGates => ({
      quickView: quickViewRef.current,
      pointerRests: pointerRef.current,
      replyReading: readReplyReading(),
    }),
    [readReplyReading],
  );
  usePhraseLife(state.mood, lang, setPhrase, readGates);
  // On the surface the body drags the window and a double press opens the quick view; the single
  // press of the toggle is for the main window only.
  const doublePress = useRef<number | null>(null);
  const onPressIn = useCallback(() => {
    if (!surface) return;
    const now = Date.now();
    const previous = doublePress.current;
    doublePress.current = now;
    if (previous !== null && now - previous <= DOUBLE_PRESS_MS) {
      doublePress.current = null;
      toggleQuickView();
    }
  }, [surface, toggleQuickView]);

  // The pointer resting on the figure keeps the ambient phrases quiet; web only, nothing of it on
  // native, where no pointer hovers.
  const handlePointerEnter = useCallback(() => {
    pointerRef.current = true;
  }, []);
  const handlePointerLeave = useCallback(() => {
    pointerRef.current = false;
  }, []);

  // The surface of an older shell, as it was before this branch: the figure at its top right in
  // the CSS drag region of the window, the bubble beside it, and the quick view under it, which
  // never drags. No companion, so no hand and no listeners of the pointer.
  if (surface) {
    return (
      <View testID={testID} style={[styles.root, styles.surface]}>
        {phrase !== null ? (
          <View style={styles.speechSurface}>
            <SlimeSpeech
              text={phrase.text}
              side="beside"
              maxWidth={SLIME_SURFACE_SPEECH_MAX_WIDTH}
              testID="slime-speech"
            />
          </View>
        ) : null}
        <PressHighlight
          onPressIn={onPressIn}
          accessibilityRole="button"
          accessibilityLabel={openLabel}
          style={styles.body}
        >
          <View
            style={SLIME_DRAG_STYLE}
            onPointerEnter={handlePointerEnter}
            onPointerLeave={handlePointerLeave}
          >
            <HearingAvatar
              avatar={avatar}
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
          <View style={[styles.quickViewSurface, SLIME_NO_DRAG_STYLE]}>
            <SlimeQuickView
              agents={state.agentInputs}
              routines={state.routines}
              surface
              onClose={closeQuickView}
            />
          </View>
        ) : null}
      </View>
    );
  }

  const side = bubbleSideOf(state.ready ? 96 : 0);
  // In a main window the root is placed at the bottom right, so the bubble rises from the bottom.
  const speechStyle: ViewStyle = side === "above" ? styles.speechAbove : styles.speechBeside;

  return (
    <View testID={testID} style={[styles.root, styles.placed(isCompactLayout, insets.bottom)]}>
      {phrase !== null ? (
        <View style={speechStyle}>
          <SlimeSpeech text={phrase.text} side={side} testID="slime-speech" />
        </View>
      ) : null}
      <PressHighlight
        onPress={toggleQuickView}
        accessibilityRole="button"
        accessibilityLabel={openLabel}
        style={styles.body}
      >
        <View onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}>
          <HearingAvatar
            avatar={avatar}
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
        <View style={styles.quickView}>
          <SlimeQuickView
            agents={state.agentInputs}
            routines={state.routines}
            onClose={closeQuickView}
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
/**
 * The avatar with what the microphone hears. The loop that follows the voice lives here, so the
 * avatar alone redraws at its pace, never the quick view that opens under it.
 */
function HearingAvatar(props: Omit<ComponentProps<typeof SlimeAvatar>, "hearing">) {
  const hearing = useSlimeHearing();
  return <SlimeAvatar {...props} hearing={hearing} />;
}

function useCloseOnNavigation(open: boolean, onClose: () => void): void {
  const getLocation = useGetCurrentRouteLocation();
  const lastPath = useRef<string | null>(null);
  // The first navigation closes too: the snapshot of the store seeds what came before.
  useEffect(() => {
    lastPath.current = getLocation().pathname;
  }, [getLocation]);
  useSubscribeRouteLocation((location) => {
    if (lastPath.current === null) return;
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
  readGates: () => SlimeLifeGates,
): void {
  const life = useMemo(() => new SlimePhraseLife({ lang, random: Math.random }), [lang]);
  useEffect(() => {
    life.setGates(readGates);
  }, [life, readGates]);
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
      const gates = readGates();
      // A phrase that waits behind the quick view or behind a reply being read stays planned, so
      // its moment keeps passing: the step is a second long while a gate holds, not a frame.
      const held = gates.quickView === true || gates.replyReading === true;
      const wait = slimeWakeInMs(life.dueAt(), shown?.until ?? null, held, Date.now());
      if (wait === null) return;
      timer = setTimeout(
        () => {
          setPhrase(life.at(Date.now()));
          schedule();
        },
        Math.max(WAKE_MIN_MS, wait),
      );
    };
    schedule();
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [life, mood, setPhrase, readGates]);
}

const styles = StyleSheet.create((theme) => ({
  root: {
    alignItems: "flex-end",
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
  // The surface of an older shell: the whole window, so what is placed from its top stays
  // inside it, and the Slime sits at its top right.
  surface: {
    flexGrow: 1,
    alignSelf: "stretch",
    alignItems: "flex-end",
    padding: theme.spacing[2],
  },
  speechSurface: {
    position: "absolute" as const,
    right: AVATAR_SIZE + theme.spacing[2],
    top: theme.spacing[2],
  },
  /** Under the Slime, its right edge in line with it, and never past the bottom of the window:
   * its lists scroll there. */
  quickViewSurface: {
    position: "absolute" as const,
    right: theme.spacing[2],
    top: AVATAR_SIZE + theme.spacing[3],
    bottom: theme.spacing[2],
    zIndex: 2,
  },
}));
