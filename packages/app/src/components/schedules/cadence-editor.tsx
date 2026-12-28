import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useReducer, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ScheduleCadence } from "@getpaseo/protocol/schedule/types";
import type { ControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import {
  CADENCE_PRESET_OPTIONS,
  normalizeScheduleFormCadence,
  ONCE_PRESET_ID,
  resolveCronPresetId,
} from "@/schedules/schedule-cadence-options";
import { buildOnceCadence, isOnceCadence, parseOnceCadence } from "@/schedules/once-cadence";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import { describeCron, validateCron } from "@/utils/schedule-format";

type CronCadence = Extract<ScheduleCadence, { type: "cron" }>;

export interface CadenceEditorProps {
  value: ScheduleCadence;
  onChange: (next: ScheduleCadence) => void;
  error?: string;
  size?: ControlSize;
  /** A moment of the schedule, used to recover the year of a once cadence's date. */
  onceReferenceIso?: string | null;
}

function getCronPreview(expression: string, timezone: string, error: string | null): string | null {
  if (error || !expression) {
    return null;
  }
  return describeCron({ type: "cron", expression, timezone }) ?? expression;
}

function buildCronCadence(expression: string, timezone: string): CronCadence {
  return { type: "cron", expression, timezone };
}

export function CadenceEditor({
  value,
  onChange,
  error,
  size = "md",
  onceReferenceIso,
}: CadenceEditorProps) {
  const { t } = useTranslation();
  const deviceTimeZone = useMemo(getDeviceTimeZone, []);
  const normalizedValue = normalizeScheduleFormCadence(value, deviceTimeZone);
  const cronTimeZone = normalizedValue.timezone ?? deviceTimeZone;
  // Once mode: the value already carries the flag of the protocol.
  const isOnce = isOnceCadence(normalizedValue);
  const onceParts = useMemo(
    () => parseOnceCadence(normalizedValue, onceReferenceIso ?? null) ?? { date: "", time: "" },
    [normalizedValue, onceReferenceIso],
  );
  const presetOptions = useMemo<SelectFieldOption<string>[]>(
    () => [
      {
        id: ONCE_PRESET_ID,
        value: ONCE_PRESET_ID,
        label: t("schedules.once"),
        testID: "schedule-cadence-preset-once",
      },
      ...CADENCE_PRESET_OPTIONS.map((option) => ({
        id: option.id,
        value: option.id,
        label: t(option.labelKey),
        testID: `schedule-cadence-preset-${option.id}`,
      })),
    ],
    [t],
  );
  const [cronText, setCronText] = useState(() => normalizedValue.expression);
  const [onceDate, setOnceDate] = useState(onceParts.date);
  const [onceTime, setOnceTime] = useState(onceParts.time);
  const [fieldResetKey, bumpFieldResetKey] = useReducer((key: number) => key + 1, 0);
  const trimmedCron = cronText.trim();
  const localCronError = trimmedCron && !isOnce ? validateCron(trimmedCron) : null;
  const effectiveError = error ?? localCronError;
  const preview = getCronPreview(trimmedCron, cronTimeZone, effectiveError ?? null);
  const selectedPresetId = isOnce ? ONCE_PRESET_ID : resolveCronPresetId(normalizedValue);
  const selectedPresetDisplay = useMemo(
    () =>
      presetOptions.find((option) => option.id === selectedPresetId) ?? {
        label: t("schedules.custom"),
      },
    [presetOptions, selectedPresetId, t],
  );

  const handlePresetChange = useCallback(
    (presetId: string) => {
      if (presetId === ONCE_PRESET_ID) {
        // The Once fields open seeded a day ahead, in the zone the cron will carry.
        const seed = new Date(Date.now() + 24 * 60 * 60_000);
        const date = `${seed.getFullYear()}-${String(seed.getMonth() + 1).padStart(2, "0")}-${String(seed.getDate()).padStart(2, "0")}`;
        const seeded = buildOnceCadence({ date, time: "09:00" }, { timezone: cronTimeZone });
        if (seeded !== null) {
          setOnceDate(date);
          setOnceTime("09:00");
          setCronText(seeded.expression);
          bumpFieldResetKey();
          onChange(seeded);
        }
        return;
      }
      const preset = CADENCE_PRESET_OPTIONS.find((option) => option.id === presetId);
      if (!preset) {
        return;
      }
      setCronText(preset.expression);
      bumpFieldResetKey();
      onChange(buildCronCadence(preset.expression, cronTimeZone));
    },
    [cronTimeZone, onChange],
  );

  const handleCronChange = useCallback(
    (text: string) => {
      setCronText(text);
      onChange(buildCronCadence(text.trim(), cronTimeZone));
    },
    [cronTimeZone, onChange],
  );

  // A field edit rebuilds the once cadence from both fields; a half-typed pair shows its own
  // error and leaves the cadence as it stood, so the form never submits a half-built once.
  // A once cadence always carries the zone of the device, whatever zone the stored schedule
  // holds: the owner picks the moment by their own clock.
  const handleOnceChange = useCallback(
    (date: string, time: string) => {
      setOnceDate(date);
      setOnceTime(time);
      const built = buildOnceCadence({ date, time }, { timezone: deviceTimeZone });
      if (built !== null) {
        setCronText(built.expression);
        onChange(built);
      }
    },
    [deviceTimeZone, onChange],
  );
  const handleOnceDate = useCallback(
    (date: string) => handleOnceChange(date, onceTime),
    [handleOnceChange, onceTime],
  );
  const handleOnceTime = useCallback(
    (time: string) => handleOnceChange(onceDate, time),
    [handleOnceChange, onceDate],
  );

  let feedback: ReactNode = null;
  if (effectiveError) {
    feedback = <Text style={styles.error}>{effectiveError}</Text>;
  } else if (isOnce) {
    feedback =
      onceDate === "" || onceTime === "" ? (
        <Text style={styles.error}>{t("schedules.onceInvalid")}</Text>
      ) : null;
  } else if (preview) {
    feedback = <Text style={styles.preview}>{preview}</Text>;
  }

  return (
    <Field label={t("schedules.cadence")}>
      <View style={styles.stack}>
        <SelectField
          label={t("schedules.cadence")}
          value={selectedPresetId === "custom" ? null : selectedPresetId}
          selectedDisplay={selectedPresetDisplay}
          options={presetOptions}
          onChange={handlePresetChange}
          placeholder={t("schedules.selectCadence")}
          emptyText={t("schedules.noCadences")}
          searchable={false}
          title={t("schedules.cadence")}
          size={size}
          triggerTestID="schedule-cadence-preset-trigger"
          field={false}
        />

        {isOnce ? (
          <>
            <Field label={t("schedules.onceDate")} testID="cadence-once-date">
              <FormTextInput
                size={size}
                initialValue={onceDate}
                onChangeText={handleOnceDate}
                placeholder="2027-01-04"
                autoCapitalize="none"
                autoCorrect={false}
                testID="cadence-once-date-input"
              />
            </Field>
            <Field label={t("schedules.onceTime")} testID="cadence-once-time">
              <FormTextInput
                size={size}
                initialValue={onceTime}
                onChangeText={handleOnceTime}
                placeholder="09:05"
                autoCapitalize="none"
                autoCorrect={false}
                testID="cadence-once-time-input"
              />
            </Field>
          </>
        ) : (
          <FormTextInput
            size={size}
            testID="cadence-cron-expression"
            accessibilityLabel={t("schedules.cron")}
            initialValue={cronText}
            resetKey={`cadence-cron-${fieldResetKey}`}
            onChangeText={handleCronChange}
            placeholder="0 9 * * *"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            style={styles.cronInput}
          />
        )}
        {feedback}
      </View>
    </Field>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: {
    gap: theme.spacing[3],
  },
  cronInput: {
    fontFamily: theme.fontFamily.mono,
  },
  preview: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  error: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
}));
