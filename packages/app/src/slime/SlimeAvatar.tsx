import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Svg, { Circle, G, Line, Path } from "react-native-svg";
import type { SlimeMood, SlimeSession } from "@getpaseo/protocol/slime/types";
import type { Theme } from "@/styles/theme";
import {
  slimeDotsOf,
  slimePaletteOf,
  slimeRaisesBrows,
  slimeToneOf,
  type SlimePalette,
} from "./slime-look";

/**
 * The Slime drawn in code: a droplet body, eyes, a face per mood, the dots of the sessions on
 * their arc, the badge that counts what needs its owner and a hearing ring while it listens. It
 * renders on web, Electron and native alike. The tones crossfade over 150 ms. No icon, no emoji,
 * no text besides the badge.
 */

export interface SlimeBadge {
  text: string;
  tone: "approval" | "open";
}

export interface SlimeAvatarProps {
  mood: SlimeMood;
  sessions: readonly SlimeSession[];
  badge: SlimeBadge | null;
  /** The microphone hears the owner: a hearing ring. */
  listening: boolean;
  /** The width of the square the figure and its arc live in; the height is the same. */
  size?: number;
  testID?: string;
}

const VIEW = 128;
const CENTRE: [number, number] = [64, 74];
const BODY_RX = 30;
const BODY_RY = 26;
const CROSSFADE_MS = 150;

/** A measure rounded to its hundredth, so the markup stays short. */
const n = (value: number): string => String(Math.round(value * 100) / 100);

/** The droplet the body is, round at its foot and drawn to a tip at its top. */
function dropletPath(cx: number, cy: number, rx: number, ry: number): string {
  const baseY = cy + ry;
  const topY = cy - ry * 1.15;
  return (
    `M${n(cx - rx * 0.55)} ${n(baseY - ry * 0.18)}` +
    `C${n(cx - rx * 1.02)} ${n(baseY - ry * 0.3)} ${n(cx - rx * 0.96)} ${n(topY + ry * 0.42)} ${n(cx)} ${n(topY)}` +
    `C${n(cx + rx * 0.96)} ${n(topY + ry * 0.42)} ${n(cx + rx * 1.02)} ${n(baseY - ry * 0.3)} ${n(cx + rx * 0.55)} ${n(baseY - ry * 0.18)}` +
    `C${n(cx + rx * 0.34)} ${n(baseY - ry * 0.02)} ${n(cx - rx * 0.34)} ${n(baseY - ry * 0.02)} ${n(cx - rx * 0.55)} ${n(baseY - ry * 0.18)}` +
    "Z"
  );
}

/** An ellipse as a path of two arcs, in the coordinates of the drawing. */
function ellipsePath(cx: number, cy: number, rx: number, ry: number): string {
  return (
    `M${n(cx - rx)} ${n(cy)}` +
    `A${n(rx)} ${n(ry)} 0 1 1 ${n(cx + rx)} ${n(cy)}` +
    `A${n(rx)} ${n(ry)} 0 1 1 ${n(cx - rx)} ${n(cy)}Z`
  );
}

function strokeInk(palette: SlimePalette) {
  return {
    fill: "none",
    stroke: palette.ink,
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
}

/** The eyes of a mood: wide while it waits for its owner, half shut in standby. */
function Eyes({ mood, palette }: { mood: SlimeMood; palette: SlimePalette }) {
  const [cx, cy] = CENTRE;
  const eyeY = cy - 8;
  const halfLid = mood === "standby";
  const wide = mood === "needs_approval";
  const rx = wide ? 3.8 : 3.4;
  let ry = 4.2;
  if (halfLid) ry = 2;
  else if (wide) ry = 4.6;
  return (
    <G>
      {[-1, 1].map((side) =>
        halfLid ? (
          <Path
            key={side}
            d={`M${n(cx + side * 11 - rx)} ${n(eyeY)}A${n(rx)} ${n(ry * 2)} 0 0 1 ${n(cx + side * 11 + rx)} ${n(eyeY)}Z`}
            fill={palette.ink}
          />
        ) : (
          <Path key={side} d={ellipsePath(cx + side * 11, eyeY, rx, ry)} fill={palette.ink} />
        ),
      )}
    </G>
  );
}

/** The mouth of a mood, and the brows a mood that asks its owner raises. */
function Mouth({ mood, palette }: { mood: SlimeMood; palette: SlimePalette }) {
  const [cx, cy] = CENTRE;
  const mouthY = cy + 6;
  let mouth: React.ReactNode;
  if (mood === "needs_approval") {
    mouth = <Path d={ellipsePath(cx, mouthY, 3.5, 3.5)} {...strokeInk(palette)} />;
  } else if (mood === "error") {
    mouth = (
      <Path
        d={`M${n(cx - 6)} ${n(mouthY - 2)}Q${n(cx)} ${n(mouthY + 3)} ${n(cx + 6)} ${n(mouthY - 2)}`}
        {...strokeInk(palette)}
      />
    );
  } else if (mood === "listening" || mood === "speaking") {
    mouth = <Path d={ellipsePath(cx, mouthY, 3.7, 2.5)} fill={palette.ink} />;
  } else if (mood === "thinking") {
    mouth = (
      <G>
        {[-1, 0, 1].map((step) => (
          <Circle key={step} cx={cx + step * 6} cy={mouthY} r={1.8} fill={palette.ink} />
        ))}
      </G>
    );
  } else if (mood === "working") {
    mouth = <Line x1={cx - 5} y1={mouthY} x2={cx + 5} y2={mouthY} {...strokeInk(palette)} />;
  } else {
    mouth = (
      <Path
        d={`M${n(cx - 6)} ${n(mouthY + 2)}Q${n(cx)} ${n(mouthY - 3)} ${n(cx + 6)} ${n(mouthY + 2)}`}
        {...strokeInk(palette)}
      />
    );
  }
  return (
    <G>
      {slimeRaisesBrows(mood) ? (
        <G>
          {[-1, 1].map((side) => (
            <Line
              key={side}
              x1={cx + side * 15.5}
              y1={cy - 13}
              x2={cx + side * 7.5}
              y2={cy - 15}
              stroke={palette.ink}
              strokeWidth={2}
              strokeLinecap="round"
            />
          ))}
        </G>
      ) : null}
      {mouth}
    </G>
  );
}

/** The dots of the sessions on their arc; a session that waits for its owner is an open ring. */
function Dots({ sessions, palette }: { sessions: readonly SlimeSession[]; palette: SlimePalette }) {
  const [cx, cy] = CENTRE;
  const dots = useMemo(() => slimeDotsOf(sessions), [sessions]);
  return (
    <G>
      {dots.map((dot, index) => (
        <Circle
          key={sessions[index]?.id ?? index}
          cx={cx + dot.x}
          cy={cy + dot.y}
          r={3}
          fill={dot.ring ? "none" : palette.yellow}
          stroke={dot.ring ? palette.yellow : "none"}
          strokeWidth={dot.ring ? 1.6 : 0}
        />
      ))}
    </G>
  );
}

/** The hearing ring: the microphone is open. */
function HearingRing({ palette }: { palette: SlimePalette }) {
  const [cx, cy] = CENTRE;
  return (
    <Circle
      cx={cx}
      cy={cy}
      r={46}
      fill="none"
      stroke={palette.yellow}
      strokeWidth={1.6}
      strokeDasharray="3 7"
      strokeOpacity={0.6}
    />
  );
}

/**
 * The Slime. The tones crossfade over 150 ms: the body is drawn once with the tone it is leaving,
 * and the body of the tone it is entering fades in over it. The palette arrives through
 * `withUnistyles`, so the figure follows the theme without a render of its own.
 */
export function SlimeAvatarInner({
  mood,
  sessions,
  badge,
  listening,
  size = 56,
  palette,
  testID,
}: SlimeAvatarProps & { palette: SlimePalette }) {
  const tone = slimeToneOf(mood, palette);

  const fade = useRef(new Animated.Value(1)).current;
  const [drawnTone, setDrawnTone] = useState(tone);
  const [entering, setEntering] = useState(false);
  const lastMood = useRef(mood);

  useEffect(() => {
    if (lastMood.current === mood) return;
    lastMood.current = mood;
    setDrawnTone(tone);
    setEntering(true);
    fade.setValue(0);
    Animated.timing(fade, { toValue: 1, duration: CROSSFADE_MS, useNativeDriver: true }).start(
      () => {
        setEntering(false);
      },
    );
  }, [mood, tone, fade]);

  const [cx, cy] = CENTRE;
  const body = dropletPath(cx, cy, BODY_RX, BODY_RY);

  return (
    <View testID={testID} style={styles.frame(size)}>
      <View style={styles.figure}>
        <Svg viewBox={`0 0 ${VIEW} ${VIEW}`} width="100%" height="100%">
          {listening ? <HearingRing palette={palette} /> : null}
          <Dots sessions={sessions} palette={palette} />
          <Path
            d={body}
            fill={drawnTone}
            stroke={palette.ink}
            strokeWidth={2}
            strokeLinejoin="round"
          />
          <Eyes mood={mood} palette={palette} />
          <Mouth mood={mood} palette={palette} />
        </Svg>
        {entering ? (
          <Animated.View pointerEvents="none" style={[styles.overlay, { opacity: fade }]}>
            <Svg viewBox={`0 0 ${VIEW} ${VIEW}`} width="100%" height="100%">
              <Path
                d={body}
                fill={tone}
                stroke={palette.ink}
                strokeWidth={2}
                strokeLinejoin="round"
              />
            </Svg>
          </Animated.View>
        ) : null}
      </View>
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

const paletteMapping = (theme: Theme) => ({
  palette: slimePaletteOf(theme.colors),
});

export const SlimeAvatar = withUnistyles(SlimeAvatarInner, paletteMapping);

const styles = StyleSheet.create((theme) => ({
  frame: (size: number) => ({
    width: size,
    height: size,
  }),
  figure: {
    width: "100%",
    height: "100%",
  },
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  badgeApproval: {
    position: "absolute",
    top: -2,
    right: -6,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: theme.spacing[0.5],
    backgroundColor: theme.colors.destructive,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.surface1,
  },
  badgeOpen: {
    position: "absolute",
    top: -2,
    right: -6,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: theme.spacing[0.5],
    backgroundColor: theme.colors.surface3,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  badgeApprovalText: {
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm + 2,
    color: theme.colors.destructiveForeground,
  },
  badgeOpenText: {
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm + 2,
    color: theme.colors.foreground,
  },
}));
