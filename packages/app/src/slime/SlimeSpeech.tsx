import { useEffect, useRef } from "react";
import { Animated, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Svg, { Path } from "react-native-svg";
import type { Theme } from "@/styles/theme";

/**
 * The bubble of a phrase, ivory closed by ink: over the head it points down at it, beside it (when
 * nothing has room above) it points left at it. Folded at 150 pt, it fades in over 150 ms. A press
 * does nothing: it is a word, not a control.
 */

export type SlimeSpeechSide = "above" | "beside";

export interface SlimeSpeechProps {
  text: string;
  side?: SlimeSpeechSide;
  /** The width the bubble is folded at: `SLIME_SPEECH_MAX_WIDTH`, or less where the window is narrow. */
  maxWidth?: number;
  testID?: string;
}

/** The bubble is folded at 150 pt. */
export const SLIME_SPEECH_MAX_WIDTH = 150;
const FADE_MS = 150;
const TAIL = 6;
const TAIL_HALF = 5;

export function SlimeSpeechInner({
  text,
  side = "above",
  maxWidth = SLIME_SPEECH_MAX_WIDTH,
  testID,
  paint,
}: SlimeSpeechProps & { paint: { ink: string; ivory: string } }) {
  const fade = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: FADE_MS, useNativeDriver: true }).start();
  }, [fade]);

  return (
    <Animated.View
      testID={testID}
      pointerEvents="none"
      style={[styles.bubble, { opacity: fade, maxWidth }]}
    >
      <Text style={styles.text}>{text}</Text>
      {side === "above" ? (
        <View style={styles.tailBelow}>
          <Svg width={TAIL * 2} height={TAIL} viewBox={`0 0 ${TAIL * 2} ${TAIL}`}>
            {/* The fill covers the border it hangs from; only the two slants are inked. */}
            <Path d={`M0 0L${TAIL} ${TAIL}L${TAIL * 2} 0Z`} fill={paint.ivory} />
            <Path
              d={`M0 0L${TAIL} ${TAIL}L${TAIL * 2} 0`}
              fill="none"
              stroke={paint.ink}
              strokeWidth={1}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </View>
      ) : (
        <View style={styles.tailBefore}>
          <Svg width={TAIL} height={TAIL * 2} viewBox={`0 0 ${TAIL} ${TAIL * 2}`}>
            <Path d={`M${TAIL} 0L0 ${TAIL_HALF}L${TAIL} ${TAIL * 2}Z`} fill={paint.ivory} />
            <Path
              d={`M${TAIL} 0L0 ${TAIL_HALF}L${TAIL} ${TAIL * 2}`}
              fill="none"
              stroke={paint.ink}
              strokeWidth={1}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </View>
      )}
    </Animated.View>
  );
}

const paintMapping = (theme: Theme) => ({
  paint: { ink: theme.colors.foreground, ivory: theme.colors.surface1 },
});

export const SlimeSpeech = withUnistyles(SlimeSpeechInner, paintMapping);

const styles = StyleSheet.create((theme) => ({
  bubble: {
    maxWidth: SLIME_SPEECH_MAX_WIDTH,
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.foreground,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.xl,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
  },
  text: {
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm + 3,
    color: theme.colors.foreground,
  },
  tailBelow: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: -(TAIL - 1),
    alignItems: "center",
  },
  tailBefore: {
    position: "absolute",
    left: -(TAIL - 1),
    top: theme.spacing[2],
  },
}));
