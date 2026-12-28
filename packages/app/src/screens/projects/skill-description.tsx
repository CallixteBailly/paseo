import type { ReactElement } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";

/** The lines the description of a skill takes on the Inspection tab; its name stays whole. */
export const SKILL_DESCRIPTION_LINES = 2;

/**
 * The description of a skill, cut at two lines: a host that carries dozens of skills keeps a
 * list there instead of a wall of text.
 */
export function SkillDescription({ description }: { description: string }): ReactElement {
  return (
    <Text
      style={styles.description}
      numberOfLines={SKILL_DESCRIPTION_LINES}
      testID="inspection-skill-description"
    >
      {description}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  description: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
