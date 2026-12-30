import { memo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useStore } from "zustand";
import { slimeEarStateStore } from "./assistant/ear-state";
import type { Theme } from "@/styles/theme";
import type { SlimeStatusDotTone } from "@getpaseo/protocol/slime/status";
import { slimeStatusDotToneOf, slimeStatusOf } from "@getpaseo/protocol/slime/status";
import type { SlimeState } from "@getpaseo/protocol/slime/types";
import { useTranslation } from "react-i18next";
import { slimeStatusSentenceOf } from "./slime-status-sentence";

/**
 * The line of status of the companion: a dot in the colour of
 * the mood and a sentence that says what there is, above the figure of the floating window. It
 * never takes the mouse: it is a word, not a control. The desktop reserves 220 by 32 for it
 * (`SLIME_STATUS_WIDTH` and `SLIME_STATUS_HEIGHT` of the desktop geometry). The stage of the
 * floating window draws it only while no host is connected: the sentence then says that the
 * companion waits for one, since nothing else is true to say. Once a host answers the figure
 * alone stands at rest, and the sentence of the status is read in the quick view.
 */

export const SLIME_STATUS_LINE_WIDTH = 220;
export const SLIME_STATUS_LINE_HEIGHT = 32;

export interface SlimeStatusLineProps {
  state: SlimeState;
  /** Whether a host is connected; without one the line waits for a host. Default true. */
  hasHost?: boolean;
  testID?: string;
}

export const SlimeStatusLine = memo(function SlimeStatusLine({
  state,
  hasHost = true,
  testID,
}: SlimeStatusLineProps) {
  const { t } = useTranslation();
  const status = slimeStatusOf(state);
  const earOpen = useStore(slimeEarStateStore, (ear) => ear.ear !== "off");
  const sentence =
    hasHost === false
      ? t("slime.surface.status.waitingForHost")
      : slimeStatusSentenceOf(status, t, { open: earOpen });
  const tone = slimeStatusDotToneOf(state.mood);
  return (
    <View testID={testID} style={styles.line}>
      <View style={styles.dot(tone)} />
      <Text numberOfLines={1} style={styles.text}>
        {sentence}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  line: {
    width: SLIME_STATUS_LINE_WIDTH,
    height: SLIME_STATUS_LINE_HEIGHT,
    // A word, not a control: the line never takes the mouse.
    pointerEvents: "none",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.base,
  },
  dot: (tone: SlimeStatusDotTone) => ({
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: dotColorOf(theme, tone),
  }),
  text: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
}));

/** The colour of the dot of a mood, as the status token names it. */
function dotColorOf(theme: Theme, tone: SlimeStatusDotTone): string {
  if (tone === "danger") return theme.colors.statusDotDanger;
  if (tone === "warning") return theme.colors.statusDotWarning;
  if (tone === "running") return theme.colors.statusDotRunning;
  return theme.colors.statusDotSuccess;
}
