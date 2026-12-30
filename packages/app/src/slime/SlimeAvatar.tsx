import { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Svg, { Circle } from "react-native-svg";
import { SLIME_PALETTE, type AvatarId } from "@getpaseo/protocol/slime/chibis";
import type { SlimeMood, SlimeSession } from "@getpaseo/protocol/slime/types";
import { isNative, isWeb } from "@/constants/platform";
import { ChibiFigure } from "./chibi/ChibiFigure";
import { useChibiLife } from "./chibi/chibi-life";
import { slimeDotsOf } from "./slime-look";
import { hearingOf, hearingRingRadius, type HearingLook } from "./voice-level";

/**
 * The square of 128 that hosts the figure of the Slime and what surrounds it: the session dots on
 * their arc, in the colours of the registry; the badge that counts what needs its owner; the ring
 * of the microphone, which answers a voice. The figure is the avatar the owner chose, alive in its
 * mood. It renders on web, Electron and native alike. No icon, no emoji, no text besides the badge.
 */

export interface SlimeBadge {
  text: string;
  tone: "approval" | "open";
}

/** What the microphone hears, as the widget follows it: the level of the voice, and its echo. */
export interface SlimeHearing {
  /** The level of the voice, 0 to 1, risen in the attack and fallen in the release. */
  readonly level: number;
  /** How far the echo of the last surge spread, 0 to 1; 1 once it is gone. */
  readonly echo: number;
}

export interface SlimeAvatarProps {
  mood: SlimeMood;
  sessions: readonly SlimeSession[];
  badge: SlimeBadge | null;
  /** The microphone hears the owner: a hearing ring. */
  listening: boolean;
  /**
   * What the microphone hears. Null keeps the ring as it always drew, at rest; the orb alone
   * reads the level in its outline.
   */
  hearing?: SlimeHearing | null;
  /** The avatar the owner chose; the Slime itself when none was chosen. */
  avatar?: AvatarId;
  /**
   * The clip the Animation menu of the companion asked for, and when it began: the figure plays
   * it once from its rest and comes back to its mood, and a clip asked while one plays replaces
   * it. While it lasts it stands over the gestures the life plays alone; the life itself is not
   * disturbed, and its blinks and lone gestures resume when the clip is over.
   */
  animation?: { readonly clip: string; readonly startedAt: number } | null;
  /** The width of the square the figure and its arc live in; the height is the same. */
  size?: number;
  testID?: string;
}

const VIEW = 128;
/** The middle the dots turn around, a little under the middle of the figure. */
const DOT_CENTRE: [number, number] = [64, 72];
/** The radius of a session dot, as the registry of the desktop has it. */
export const SLIME_DOT_RADIUS = 5.5;

/** The colour of a session dot: what runs is yellow, what failed red, what ended green, the rest
 * grey; a session that waits for its owner is an open yellow ring. */
function dotColourOf(status: SlimeSession["status"]): string {
  if (status === "running") return SLIME_PALETTE.yellow;
  if (status === "error") return SLIME_PALETTE.red;
  if (status === "done") return SLIME_PALETTE.green;
  return SLIME_PALETTE.grey;
}

/** Whether the owner asked the system to reduce motion; false while it cannot be read. */
export function useReduceMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (isWeb && typeof window.matchMedia === "function") {
      const query = window.matchMedia("(prefers-reduced-motion: reduce)");
      setReduced(query.matches);
      const onChange = (event: MediaQueryListEvent): void => setReduced(event.matches);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    }
    if (isNative) {
      let live = true;
      void Promise.resolve(AccessibilityInfo.isReduceMotionEnabled?.())
        .then((value: boolean | undefined) => {
          if (live && value !== undefined) setReduced(Boolean(value));
          return undefined;
        })
        .catch(() => undefined);
      const subscription = AccessibilityInfo.addEventListener?.(
        "reduceMotionChanged",
        (value: boolean) => setReduced(Boolean(value)),
      );
      return () => {
        live = false;
        subscription?.remove();
      };
    }
    return undefined;
  }, []);
  return reduced;
}

/** The dots of the sessions on their arc; a session that waits for its owner is an open ring. */
function Dots({ sessions }: { sessions: readonly SlimeSession[] }) {
  const dots = slimeDotsOf(sessions);
  const [cx, cy] = DOT_CENTRE;
  const named = dots.map((dot, index) => {
    const session = sessions[index];
    return {
      id: session?.id ?? `dot${dot.x}`,
      colour: session === undefined ? SLIME_PALETTE.grey : dotColourOf(session.status),
      dot,
    };
  });
  return (
    <>
      {named.map((entry) => (
        <Circle
          key={`backing-${entry.id}`}
          cx={cx + entry.dot.x}
          cy={cy + entry.dot.y}
          // A backing of ink, so a dot reads on any wallpaper.
          r={SLIME_DOT_RADIUS + 1.5}
          fill={SLIME_PALETTE.ink}
        />
      ))}
      {named.map((entry) =>
        entry.dot.ring ? (
          <Circle
            key={`ring-${entry.id}`}
            cx={cx + entry.dot.x}
            cy={cy + entry.dot.y}
            r={SLIME_DOT_RADIUS - 1}
            fill="none"
            stroke={entry.colour}
            strokeWidth={2}
          />
        ) : (
          <Circle
            key={`dot-${entry.id}`}
            cx={cx + entry.dot.x}
            cy={cy + entry.dot.y}
            r={SLIME_DOT_RADIUS}
            fill={entry.colour}
          />
        ),
      )}
    </>
  );
}

/** The hearing ring: the microphone is open, and a voice answers in it. An echo spreads out from
 * a surge and fades as it goes. */
function HearingRing({ look }: { look: HearingLook }) {
  const [cx, cy] = DOT_CENTRE;
  const rest = hearingRingRadius();
  return (
    <>
      <Circle
        cx={cx}
        cy={cy}
        r={rest + look.spread}
        fill="none"
        stroke={SLIME_PALETTE.yellow}
        strokeWidth={look.width}
        strokeDasharray="3 7"
        strokeOpacity={look.opacity}
      />
      {look.echo > 0 ? (
        <Circle
          cx={cx}
          cy={cy}
          r={rest + look.spread + 10 * look.echoSpread}
          fill="none"
          stroke={SLIME_PALETTE.yellow}
          strokeWidth={1.2}
          strokeOpacity={look.echo}
        />
      ) : null}
    </>
  );
}

/** The Slime: the figure of the avatar chosen, and what surrounds it. */
export function SlimeAvatarInner({
  mood,
  sessions,
  badge,
  listening,
  hearing = null,
  avatar,
  animation = null,
  size = 56,
  testID,
}: SlimeAvatarProps) {
  const chosen: AvatarId = avatar ?? "slime";
  const reduceMotion = useReduceMotion();
  const life = useChibiLife(mood, chosen, reduceMotion);
  const look = hearingOf({
    listening,
    level: hearing?.level ?? 0,
    echo: hearing?.echo ?? 1,
    reduceMotion,
  });
  const voice = useMemo(
    () => (hearing === null ? null : { level: look.level, still: reduceMotion }),
    [hearing, look.level, reduceMotion],
  );

  return (
    <View testID={testID} style={styles.frame(size)}>
      {/* A voice lifts the body, by four hundredths of its size at most. */}
      <View style={look.lift > 0 ? styles.lift(-look.lift * size) : undefined}>
        <ChibiFigure
          avatar={chosen}
          mood={mood}
          size={size}
          reduceMotion={reduceMotion}
          blinkAt={life.blinkAt}
          gesture={animation ?? life.gesture}
          voice={voice}
          testID="slime-figure"
        />
      </View>
      <Svg
        viewBox={`0 0 ${VIEW} ${VIEW}`}
        width={size}
        height={size}
        style={styles.overlay as never}
        pointerEvents="none"
      >
        {look.ring ? <HearingRing look={look} /> : null}
        <Dots sessions={sessions} />
      </Svg>
      {badge !== null ? (
        <View
          testID="slime-badge"
          style={badge.tone === "approval" ? styles.badgeApproval : styles.badgeOpen}
        >
          <Text style={badge.tone === "approval" ? styles.badgeApprovalText : styles.badgeOpenText}>
            {badge.text}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const paletteMapping = () => ({});

export const SlimeAvatar = withUnistyles(SlimeAvatarInner, paletteMapping);

const styles = StyleSheet.create((theme) => ({
  frame: (size: number) => ({
    width: size,
    height: size,
  }),
  lift: (dy: number) => ({
    transform: [{ translateY: dy }],
  }),
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
  },
  badgeApproval: {
    position: "absolute",
    top: -2,
    right: -6,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: theme.spacing[0.5],
    backgroundColor: SLIME_PALETTE.yellow,
    borderWidth: theme.borderWidth[1],
    borderColor: SLIME_PALETTE.line,
  },
  badgeOpen: {
    position: "absolute",
    top: -2,
    right: -6,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: theme.spacing[0.5],
    backgroundColor: SLIME_PALETTE.ink,
    borderWidth: theme.borderWidth[1],
    borderColor: SLIME_PALETTE.line,
  },
  badgeApprovalText: {
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm + 2,
    color: SLIME_PALETTE.ink,
  },
  badgeOpenText: {
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm + 2,
    color: SLIME_PALETTE.ivory,
  },
}));
