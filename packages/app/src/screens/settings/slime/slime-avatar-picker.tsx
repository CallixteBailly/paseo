import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AVATAR_IDS, type AvatarId } from "@getpaseo/protocol/slime/chibis";
import type { SlimeMood } from "@getpaseo/protocol/slime/types";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ChibiFigure } from "@/slime/chibi/ChibiFigure";

/**
 * The choice of the avatar: the gallery of the fourteen, each alive at rest, the row of the eight
 * states on a large figure, and the line that names the authors of the sprite packs. A press on a
 * card chooses; a press on a state shows it.
 */

/** The eight states the preview shows, in the order they are listed. */
const PREVIEW_MOODS: readonly SlimeMood[] = [
  "idle",
  "working",
  "thinking",
  "speaking",
  "needs_approval",
  "error",
  "standby",
  "listening",
];

export function SlimeAvatarGallery({
  chosen,
  onChoose,
}: {
  chosen: AvatarId;
  onChoose: (avatar: AvatarId) => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={styles.gallery} testID="slime-avatar-gallery">
      {AVATAR_IDS.map((id) => (
        <GalleryCard
          key={id}
          avatar={id}
          chosen={id === chosen}
          onChoose={onChoose}
          label={t(`settings.slime.avatar.names.${id}`)}
        />
      ))}
    </View>
  );
}

function GalleryCard({
  avatar,
  chosen,
  onChoose,
  label,
}: {
  avatar: AvatarId;
  chosen: boolean;
  onChoose: (avatar: AvatarId) => void;
  label: string;
}) {
  const handlePress = useCallback(() => onChoose(avatar), [avatar, onChoose]);
  const state = useMemo(() => ({ checked: chosen }), [chosen]);
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={state}
      aria-checked={chosen}
      style={[styles.card, chosen ? styles.cardChosen : styles.cardPlain]}
      testID={`slime-avatar-card-${avatar}`}
    >
      <View style={styles.cardFigure}>
        <ChibiFigure
          avatar={avatar}
          mood="idle"
          size={48}
          testID={`slime-avatar-figure-${avatar}`}
        />
      </View>
      <Text style={chosen ? styles.cardNameChosen : styles.cardName}>{label}</Text>
    </PressHighlight>
  );
}

export function SlimeAvatarStates({ avatar }: { avatar: AvatarId }) {
  const { t } = useTranslation();
  const [mood, setMood] = useState<SlimeMood>("idle");
  const moodProps = { dataSet: { mood } } as object;
  return (
    <View style={styles.states} testID="slime-avatar-states">
      <View style={styles.statesFigure} {...moodProps}>
        <ChibiFigure avatar={avatar} mood={mood} size={96} testID="slime-avatar-preview" />
      </View>
      <View style={styles.stateButtons}>
        {PREVIEW_MOODS.map((moodOption) => (
          <StateButton
            key={moodOption}
            mood={moodOption}
            selected={moodOption === mood}
            label={t(`settings.slime.avatar.states.${moodOption}`)}
            onPress={setMood}
          />
        ))}
      </View>
    </View>
  );
}

function StateButton({
  mood,
  selected,
  label,
  onPress,
}: {
  mood: SlimeMood;
  selected: boolean;
  label: string;
  onPress: (mood: SlimeMood) => void;
}) {
  const handlePress = useCallback(() => onPress(mood), [mood, onPress]);
  const state = useMemo(() => ({ selected }), [selected]);
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={state}
      aria-pressed={selected}
      style={[styles.stateButton, selected ? styles.stateButtonChosen : styles.stateButtonPlain]}
      testID={`slime-state-${mood}`}
    >
      <Text style={selected ? styles.stateButtonLabelChosen : styles.stateButtonLabel}>
        {label}
      </Text>
    </PressHighlight>
  );
}

export function SlimeAvatarCredit() {
  const { t } = useTranslation();
  return (
    <Text style={styles.credit} testID="slime-avatar-credit">
      {t("settings.slime.avatar.credit")}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  gallery: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
  card: {
    width: 88,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    alignItems: "center",
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[1],
  },
  cardPlain: {
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  cardChosen: {
    borderColor: theme.colors.foreground,
    backgroundColor: theme.colors.surface2,
  },
  cardFigure: {
    height: 52,
    alignItems: "center",
    justifyContent: "center",
  },
  cardName: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    textAlign: "center",
  },
  cardNameChosen: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: "600",
    textAlign: "center",
  },
  states: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
  statesFigure: {
    width: 96,
    height: 96,
    alignItems: "center",
    justifyContent: "center",
  },
  stateButtons: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  stateButton: {
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
  },
  stateButtonPlain: {
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  stateButtonChosen: {
    borderColor: theme.colors.foreground,
    backgroundColor: theme.colors.surface3,
  },
  stateButtonLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  stateButtonLabelChosen: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: "600",
  },
  credit: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    paddingVertical: theme.spacing[2],
  },
}));
