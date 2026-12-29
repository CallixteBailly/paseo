import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SpeechSettingsPatch } from "@getpaseo/protocol/speech/rpc-schemas";
import type { SlimeSpeechVoice } from "@getpaseo/protocol/slime/speech";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
  SettingsSection,
} from "@/components/settings";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useSettingsHostSelection } from "@/navigation/settings-presentation";
import { speakSlimeSpeech, useSlimeSpeechSnapshot } from "@/slime/voice";
import { useHostFeature, useHostFeatureAvailability } from "@/runtime/host-features";
import { useHosts, useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  SLIME_VOICE_PROVIDERS,
  SLIME_VOICE_SAMPLE_SENTENCE,
  buildSlimeVoiceAutoPatch,
  buildSlimeVoiceMacOsPatch,
  buildSlimeVoiceOptions,
  buildSlimeVoiceQwenPatch,
  parseSpeed,
  pythonPathIsAbsolute,
  slimeVoiceSiteOf,
  type SlimeVoiceMacOsFields,
  type SlimeVoiceProvider,
  type SlimeVoiceQwenFields,
  type SlimeVoiceSite,
} from "./slime-voice-settings";

/**
 * The block "Voice of the Slime" of the Slime section: the provider among the three the form
 * offers (the automatic voice, the voice of macOS, Qwen3-TTS), the voice of that provider as the
 * daemon lists it, and a button that reads one sentence to let the owner hear it. Every change
 * patches `features.slime.tts` of the config of the daemon, the way the page of the voice patches
 * its own sites; a refusal of the daemon is shown in its sentence, never thrown.
 */

/** The host whose Slime voice this block sets: the one Settings points at, else the first. */
export function useSlimeVoiceHost(): { serverId: string | null; supported: boolean } {
  const selected = useSettingsHostSelection();
  const hosts = useHosts();
  const serverId = selected ?? hosts[0]?.serverId ?? null;
  const supported = useHostFeature(serverId, "slimeSpeech");
  return { serverId, supported };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function speedText(speed: number | undefined): string {
  return speed === undefined ? "" : String(speed);
}

/** The provider the form shows: the one picked here, else the one the daemon's config holds. */
function providerOf(
  site: SlimeVoiceSite | null,
  picked: SlimeVoiceProvider | null,
): { provider: SlimeVoiceProvider | null; unknownId: string | null } {
  if (picked !== null) return { provider: picked, unknownId: null };
  if (site === null) return { provider: "auto", unknownId: null };
  if (site.provider === "unknown") return { provider: null, unknownId: site.id };
  return { provider: site.provider, unknownId: null };
}

/** The key of the pace sentence when the pace is not one, else nothing. */
function speedErrorOf(speed: string): "settings.slime.voice.speedError" | undefined {
  return parseSpeed(speed).error === "speed" ? "settings.slime.voice.speedError" : undefined;
}

interface ProviderRowsProps {
  disabled: boolean;
  voices: SlimeSpeechVoice[];
}

function MacOsVoiceRows({
  fields,
  voices,
  disabled,
  onFields,
  speedError,
}: ProviderRowsProps & {
  fields: SlimeVoiceMacOsFields;
  onFields: (next: SlimeVoiceMacOsFields) => void;
  speedError: "settings.slime.voice.speedError" | undefined;
}) {
  const { t } = useTranslation();
  const chooseVoice = useCallback(
    (voice: string) => onFields({ ...fields, voice: voice || null }),
    [fields, onFields],
  );
  const editSpeed = useCallback(
    (speed: string) => onFields({ ...fields, speed }),
    [fields, onFields],
  );
  return (
    <>
      <SettingsRow label={t("settings.slime.voice.voice")} testID="slime-voice-voice">
        <SettingsSelect
          label={t("settings.slime.voice.voice")}
          value={fields.voice ?? undefined}
          options={buildSlimeVoiceOptions(voices, fields.voice)}
          onValueChange={chooseVoice}
          disabled={disabled}
        />
      </SettingsRow>
      <SettingsInput
        label={t("settings.slime.voice.speed")}
        initialValue={fields.speed}
        onChangeText={editSpeed}
        error={speedError === undefined ? undefined : t(speedError)}
        disabled={disabled}
        testID="slime-voice-speed"
      />
    </>
  );
}

function QwenVoiceRows({
  fields,
  voices,
  disabled,
  onFields,
  speedError,
}: ProviderRowsProps & {
  fields: SlimeVoiceQwenFields;
  onFields: (next: SlimeVoiceQwenFields) => void;
  speedError: "settings.slime.voice.speedError" | undefined;
}) {
  const { t } = useTranslation();
  const editModel = useCallback(
    (model: string) => onFields({ ...fields, model: model.trim() === "" ? null : model }),
    [fields, onFields],
  );
  const chooseSpeaker = useCallback(
    (speaker: string) => onFields({ ...fields, speaker: speaker || null }),
    [fields, onFields],
  );
  const editInstruct = useCallback(
    (instruct: string) =>
      onFields({ ...fields, instruct: instruct.trim() === "" ? null : instruct }),
    [fields, onFields],
  );
  const editSpeed = useCallback(
    (speed: string) => onFields({ ...fields, speed }),
    [fields, onFields],
  );
  const editPythonPath = useCallback(
    (pythonPath: string) =>
      onFields({ ...fields, pythonPath: pythonPath.trim() === "" ? null : pythonPath }),
    [fields, onFields],
  );
  return (
    <>
      <SettingsInput
        label={t("settings.slime.voice.model")}
        initialValue={fields.model ?? ""}
        onChangeText={editModel}
        disabled={disabled}
        testID="slime-voice-model"
      />
      <SettingsRow label={t("settings.slime.voice.speaker")} testID="slime-voice-speaker">
        <SettingsSelect
          label={t("settings.slime.voice.speaker")}
          value={fields.speaker ?? undefined}
          options={buildSlimeVoiceOptions(voices, fields.speaker)}
          onValueChange={chooseSpeaker}
          disabled={disabled}
        />
      </SettingsRow>
      <SettingsInput
        label={t("settings.slime.voice.instruct")}
        initialValue={fields.instruct ?? ""}
        onChangeText={editInstruct}
        disabled={disabled}
        testID="slime-voice-instruct"
      />
      <SettingsInput
        label={t("settings.slime.voice.speed")}
        initialValue={fields.speed}
        onChangeText={editSpeed}
        error={speedError === undefined ? undefined : t(speedError)}
        disabled={disabled}
        testID="slime-voice-qwen-speed"
      />
      <SettingsInput
        label={t("settings.slime.voice.pythonPath")}
        initialValue={fields.pythonPath ?? ""}
        onChangeText={editPythonPath}
        error={
          pythonPathIsAbsolute(fields.pythonPath ?? "")
            ? undefined
            : t("settings.slime.voice.pythonPathError")
        }
        disabled={disabled}
        testID="slime-voice-python-path"
      />
    </>
  );
}

export function SlimeVoiceBlock() {
  const { t } = useTranslation();
  const { serverId, supported } = useSlimeVoiceHost();
  // The fact of the voice is read as an availability: while the answer of the daemon is not
  // known yet, nothing says the daemon must be updated, so no sentence of that kind flashes at
  // the opening.
  const availability = useHostFeatureAvailability(serverId, "slimeSpeech");
  const isConnected = useHostRuntimeIsConnected(serverId ?? "");
  const client = useHostRuntimeClient(serverId ?? "");
  const { config, patchConfig } = useDaemonConfig(serverId);
  // What the reader of this window mirrors: a reading refused by the daemon is its sentence,
  // shown here, since the mood alone would leave an installation without a voice unanswered.
  const reading = useSlimeSpeechSnapshot();

  const tts = config?.features?.slime?.tts;
  const site = useMemo(() => slimeVoiceSiteOf(tts), [tts]);
  const [picked, setPicked] = useState<SlimeVoiceProvider | null>(null);
  const { provider, unknownId } = providerOf(site, picked);

  const [macOs, setMacOs] = useState<SlimeVoiceMacOsFields>({ voice: null, speed: "" });
  const [qwen, setQwen] = useState<SlimeVoiceQwenFields>({
    model: null,
    speaker: null,
    instruct: null,
    speed: "",
    pythonPath: null,
  });
  // The drafts follow the daemon's config once per provider: retyping in a field must never be
  // clobbered by the answer of the patch it sent. The seed also remounts the rows (the key
  // below), since the fields of text read their first value once, at their mount.
  const seededProvider = useRef<string>("none");
  const [seedKey, setSeedKey] = useState(0);
  useEffect(() => {
    const current = site === null ? "none" : site.provider;
    if (seededProvider.current === current) return;
    seededProvider.current = current;
    setPicked(null);
    setSeedKey((key) => key + 1);
    if (site?.provider === "macos") {
      setMacOs({ voice: site.voice ?? null, speed: speedText(site.speed) });
    }
    if (site?.provider === "qwen") {
      setQwen({
        model: site.model ?? null,
        speaker: site.speaker ?? null,
        instruct: site.instruct ?? null,
        speed: speedText(site.speed),
        pythonPath: site.pythonPath ?? null,
      });
    }
  }, [site]);

  const [voices, setVoices] = useState<SlimeSpeechVoice[]>([]);
  const listVoices = client !== null && isConnected && provider !== null && provider !== "auto";
  useEffect(() => {
    if (!listVoices || client === null) {
      setVoices([]);
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      try {
        const result = await client.slimeSpeechVoices();
        if (!cancelled) setVoices(result.voices);
      } catch {
        // A daemon that names no voice leaves the list empty; the owner can still type one.
        if (!cancelled) setVoices([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, listVoices]);

  const [saveSentence, setSaveSentence] = useState<string | null>(null);
  const save = useCallback(
    async (patch: NonNullable<SpeechSettingsPatch["slime"]>): Promise<void> => {
      try {
        const updated = await patchConfig({ features: { slime: patch } });
        if (!updated) {
          setSaveSentence(t("settings.voice.offline"));
          return;
        }
        setSaveSentence(null);
      } catch (error: unknown) {
        // A refusal of the daemon is its sentence, never a thrown error.
        setSaveSentence(messageOf(error));
      }
    },
    [patchConfig, t],
  );

  const changeMacOs = useCallback(
    (next: SlimeVoiceMacOsFields) => {
      setMacOs(next);
      const built = buildSlimeVoiceMacOsPatch(next);
      if (built.error === null) void save(built.patch);
    },
    [save],
  );
  const changeQwen = useCallback(
    (next: SlimeVoiceQwenFields) => {
      setQwen(next);
      const built = buildSlimeVoiceQwenPatch(next);
      // A relative path of the interpreter is refused by the form: nothing is saved while it
      // stands, or the daemon would be told a site the form shows as wrong.
      if (built.error === null && pythonPathIsAbsolute(next.pythonPath ?? "")) {
        void save(built.patch);
      }
    },
    [save],
  );
  const chooseProvider = useCallback(
    (next: SlimeVoiceProvider) => {
      setPicked(next);
      setSaveSentence(null);
      if (next === "auto") {
        void save(buildSlimeVoiceAutoPatch());
        return;
      }
      if (next === "macos") {
        const built = buildSlimeVoiceMacOsPatch(macOs);
        // A draft the form refuses is not saved: the site stays as the daemon holds it.
        if (built.error === null) void save(built.patch);
        return;
      }
      const built = buildSlimeVoiceQwenPatch(qwen);
      if (built.error === null) void save(built.patch);
    },
    [macOs, qwen, save],
  );

  const [hearing, setHearing] = useState(false);
  const [hearSentence, setHearSentence] = useState<string | null>(null);
  const hear = useCallback(() => {
    setHearing(true);
    setHearSentence(null);
    void (async () => {
      try {
        // The ask goes through the reader of this window: the reading is its own, and its audio
        // is played here instead of being dropped by a reader that holds no reading.
        const result = await speakSlimeSpeech([SLIME_VOICE_SAMPLE_SENTENCE]);
        setHearing(false);
        // Nothing will be read: the daemon names no voice; its own sentence says why when it has one.
        if (result.speechId === null) setHearSentence(t("settings.slime.voice.noVoice"));
      } catch (error: unknown) {
        setHearing(false);
        setHearSentence(messageOf(error));
      }
    })();
  }, [t]);

  if (serverId === null) return null;

  const macOsSpeedError = provider === "macos" ? speedErrorOf(macOs.speed) : undefined;
  const qwenSpeedError = provider === "qwen" ? speedErrorOf(qwen.speed) : undefined;
  const readingSentence = reading.kind === "refused" ? reading.sentence : null;

  return (
    <SettingsSection
      title={t("settings.slime.voiceTitle")}
      info={t("settings.slime.voiceInfo")}
      testID="slime-voice"
    >
      <SlimeVoiceAlerts
        isConnected={isConnected}
        availability={availability}
        unknownId={unknownId}
        hearSentence={hearSentence}
        saveSentence={saveSentence}
        readingSentence={readingSentence}
      />
      {supported ? (
        <SlimeVoiceCard
          // The rows of a provider are remounted at each reseed of its drafts, so their fields
          // of text show the values of the site instead of the empty first drafts.
          key={`slime-voice-${seedKey}`}
          disabled={!isConnected}
          provider={provider}
          unknownId={unknownId}
          voices={voices}
          macOs={macOs}
          qwen={qwen}
          macOsSpeedError={macOsSpeedError}
          qwenSpeedError={qwenSpeedError}
          hearing={hearing}
          onProvider={chooseProvider}
          onMacOs={changeMacOs}
          onQwen={changeQwen}
          onHear={hear}
        />
      ) : null}
    </SettingsSection>
  );
}

function SlimeVoiceAlerts(input: {
  isConnected: boolean;
  /** The fact of the voice of the daemon, or null while it is not known yet. */
  availability: boolean | null;
  unknownId: string | null;
  hearSentence: string | null;
  saveSentence: string | null;
  /** The sentence of the last refusal the reader of this window mirrored, or null. */
  readingSentence: string | null;
}) {
  const { t } = useTranslation();
  return (
    <>
      {input.availability === false ? (
        <Alert
          size="md"
          variant="warning"
          title={t("settings.slime.voice.updateHost")}
          testID="slime-voice-update-host"
        />
      ) : null}
      {input.availability === true && !input.isConnected ? (
        <Alert
          size="md"
          variant="warning"
          title={t("settings.voice.offline")}
          testID="slime-voice-offline"
        />
      ) : null}
      {input.availability === true && input.unknownId !== null ? (
        <Alert
          size="md"
          variant="info"
          title={t("settings.voice.unknownProvider", { provider: input.unknownId })}
          testID="slime-voice-unknown-provider"
        />
      ) : null}
      {input.hearSentence !== null ? (
        <Alert
          size="md"
          variant="warning"
          title={input.hearSentence}
          testID="slime-voice-refusal"
        />
      ) : null}
      {input.readingSentence !== null ? (
        <Alert
          size="md"
          variant="warning"
          title={input.readingSentence}
          testID="slime-voice-reading-refusal"
        />
      ) : null}
      {input.saveSentence !== null ? (
        <Alert
          size="md"
          variant="warning"
          title={input.saveSentence}
          testID="slime-voice-save-error"
        />
      ) : null}
    </>
  );
}

function SlimeVoiceCard(input: {
  disabled: boolean;
  provider: SlimeVoiceProvider | null;
  unknownId: string | null;
  voices: SlimeSpeechVoice[];
  macOs: SlimeVoiceMacOsFields;
  qwen: SlimeVoiceQwenFields;
  macOsSpeedError: "settings.slime.voice.speedError" | undefined;
  qwenSpeedError: "settings.slime.voice.speedError" | undefined;
  hearing: boolean;
  onProvider: (provider: SlimeVoiceProvider) => void;
  onMacOs: (fields: SlimeVoiceMacOsFields) => void;
  onQwen: (fields: SlimeVoiceQwenFields) => void;
  onHear: () => void;
}) {
  const { t } = useTranslation();
  return (
    <SettingsCard>
      <SettingsRow label={t("settings.slime.voice.provider")} testID="slime-voice-provider">
        <SettingsSelect<SlimeVoiceProvider>
          label={t("settings.slime.voice.provider")}
          value={input.provider ?? undefined}
          placeholder={input.provider === null ? (input.unknownId ?? undefined) : undefined}
          options={SLIME_VOICE_PROVIDERS.map((choice) => ({
            value: choice,
            label: t(`settings.slime.voice.${choice}`),
          }))}
          onValueChange={input.onProvider}
          disabled={input.disabled}
        />
      </SettingsRow>
      {input.provider === "macos" ? (
        <MacOsVoiceRows
          fields={input.macOs}
          voices={input.voices}
          disabled={input.disabled}
          onFields={input.onMacOs}
          speedError={input.macOsSpeedError}
        />
      ) : null}
      {input.provider === "qwen" ? (
        <QwenVoiceRows
          fields={input.qwen}
          voices={input.voices}
          disabled={input.disabled}
          onFields={input.onQwen}
          speedError={input.qwenSpeedError}
        />
      ) : null}
      <SettingsRow
        label={t("settings.slime.voice.hear")}
        hint={input.hearing ? t("settings.slime.voice.hearing") : undefined}
        testID="slime-voice-hear-row"
      >
        <Button
          variant="outline"
          onPress={input.onHear}
          disabled={input.disabled || input.hearing}
          testID="slime-voice-hear"
        >
          {t("settings.slime.voice.hear")}
        </Button>
      </SettingsRow>
    </SettingsCard>
  );
}
