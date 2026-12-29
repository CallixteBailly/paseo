import { useCallback, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { SlimeAgentReadiness, SlimeApprovals } from "@getpaseo/protocol/slime/agent";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useMenuTrigger } from "@/components/ui/menu";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSelect, SettingsSwitch } from "@/components/settings";
import { useAppSettings } from "@/hooks/use-settings";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostFeature } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  ensureSlimeAssistant,
  slimeReadinessSentence,
  type SlimeEnsureOutcome,
} from "@/slime/assistant/assistant-client";
import { useSlimeAssistantAgent } from "@/slime/assistant/agent-store";
import { useEnsureSlimeAssistant } from "@/slime/assistant/use-ensure-slime-assistant";

/**
 * The brain of the Slime in its settings: the provider and the model it thinks with, among what
 * the host serves, with the sentence of what a model answers; the reading of the replies of the
 * sessions; the approvals it acts with; and the switch of its wake word, whose effect a later
 * plan gives it: today it only stores its value.
 */

interface BrainOption {
  value: string;
  label: string;
}

/** The providers the host serves, with the daemon default first, and the saved one kept. */
function slimeBrainProviderOptions(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  saved: string,
  daemonDefaultLabel: string,
): BrainOption[] {
  const options: BrainOption[] = [{ value: "", label: daemonDefaultLabel }];
  for (const entry of entries ?? []) {
    if (!entry.enabled) continue;
    options.push({ value: entry.provider, label: entry.label ?? entry.provider });
  }
  if (saved !== "" && !options.some((option) => option.value === saved)) {
    options.push({ value: saved, label: saved });
  }
  return options;
}

/** The models of the chosen provider, with the daemon default first, and the saved one kept. */
function slimeBrainModelOptions(
  entries: readonly ProviderSnapshotEntry[] | undefined,
  providerId: string,
  saved: string,
  daemonDefaultLabel: string,
): BrainOption[] {
  const options: BrainOption[] = [{ value: "", label: daemonDefaultLabel }];
  const entry = (entries ?? []).find((candidate) => candidate.provider === providerId);
  for (const model of entry?.models ?? []) {
    if (model.isSelectable === false) continue;
    options.push({ value: model.id, label: model.label });
  }
  if (saved !== "" && !options.some((option) => option.value === saved)) {
    options.push({ value: saved, label: saved });
  }
  return options;
}

/** What the line under the pickers says: what the Slime thinks with, and whether a model answers. */
function slimeBrainLine(
  providerId: string | null,
  model: string | null,
  readiness: SlimeAgentReadiness | null,
  providerOptions: readonly BrainOption[],
  modelOptions: readonly BrainOption[],
  daemonDefaultLabel: string,
  translate: (key: string, values?: Record<string, unknown>) => string,
): string | undefined {
  const sentences: string[] = [];
  if (providerId !== null) {
    const providerLabel =
      providerOptions.find((option) => option.value === providerId)?.label ?? providerId;
    // The label of the picker when it has one, the id the daemon names otherwise.
    const modelLabel =
      model === null
        ? daemonDefaultLabel
        : (modelOptions.find((option) => option.value === model)?.label ?? model);
    sentences.push(
      translate("settings.slime.assistant.model.thinks", {
        provider: providerLabel,
        model: modelLabel,
      }),
    );
  }
  if (readiness !== null) {
    sentences.push(translate(slimeReadinessSentence(readiness)));
  }
  return sentences.length === 0 ? undefined : sentences.join(" ");
}

/** What the block holds of an ask: a readiness that says why no model answers, or nothing. */
function readinessOf(outcome: SlimeEnsureOutcome): SlimeAgentReadiness | null {
  if (outcome.readiness === "ready") return null;
  return outcome.readiness;
}

/** The chip of one picker of the brain: a button that is itself the trigger of its menu. */
function BrainPickerButton({ label, testID }: { label: string; testID: string }) {
  const ref = useRef<View>(null);
  const trigger = useMenuTrigger({ ref });
  const accessibilityState = useMemo(() => ({ expanded: trigger.open }), [trigger.open]);
  return (
    <Button
      {...trigger.webProps}
      ref={trigger.ref}
      variant="outline"
      size="sm"
      numberOfLines={1}
      accessibilityLabel={label}
      accessibilityState={accessibilityState}
      onPress={trigger.onPress}
      testID={testID}
    >
      {label}
    </Button>
  );
}

/** One choice of a picker of the brain, worded as the menu of the page of providers words it. */
function BrainOptionRow({
  option,
  selected,
  onPick,
}: {
  option: BrainOption;
  selected: boolean;
  onPick: (value: string) => void;
}) {
  const pick = useCallback(() => onPick(option.value), [onPick, option.value]);
  return (
    <DropdownMenuItem selected={selected} onSelect={pick}>
      {option.label}
    </DropdownMenuItem>
  );
}

export function SlimeAssistantBlock() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  // The host whose brain this block sets: the one the widget asks (the first of the window),
  // so the rows here never write at a host the quick view and the talk do not use.
  const hosts = useHosts();
  const serverId = hosts[0]?.serverId ?? null;
  const supported = useHostFeature(serverId, "slimeAgent");
  // The same source as the page of providers: what the host serves, its providers and models.
  const { entries } = useProvidersSnapshot(serverId);
  const slimeAgent = useSlimeAssistantAgent();
  // What the last ask answered when no model was there, kept while the store knows no agent.
  const [refused, setRefused] = useState<SlimeAgentReadiness | null>(null);
  // The agent is asked once in the background too, so the line shows settled values.
  useEnsureSlimeAssistant({
    serverId: serverId ?? undefined,
    onOutcome: (outcome) => setRefused(readinessOf(outcome)),
  });

  const askForAgent = useCallback(
    (patch: { providerId: string; model: string; approvals?: SlimeApprovals }) => {
      // A host that gives the Slime no agent takes nothing of this block: the row of the model
      // is hidden, and the asks would be refused.
      if (serverId === null || !supported) return;
      const client = useSessionStore.getState().sessions[serverId]?.client ?? null;
      if (client === null) return;
      void (async () => {
        const outcome = await ensureSlimeAssistant({ serverId, client, settings: patch });
        setRefused(readinessOf(outcome));
      })();
    },
    [serverId, supported],
  );

  const chooseProvider = useCallback(
    (providerId: string) => {
      // A model of another provider does not follow its provider here: the daemon takes over.
      // No approvals on this ask: the daemon keeps what the agent has (R3-10).
      void (async () => {
        await updateSettings({ slimeProviderId: providerId, slimeModel: "" });
        askForAgent({ providerId, model: "" });
      })();
    },
    [askForAgent, updateSettings],
  );
  const chooseModel = useCallback(
    (model: string) => {
      void (async () => {
        await updateSettings({ slimeModel: model });
        askForAgent({ providerId: settings.slimeProviderId, model });
      })();
    },
    [askForAgent, settings.slimeProviderId, updateSettings],
  );
  const chooseApprovals = useCallback(
    (approvals: SlimeApprovals) => {
      void (async () => {
        await updateSettings({ slimeApprovals: approvals });
        // The approvals are fixed at the creation of the agent: the daemon replaces it, and the
        // memory of the Slime carries over. The one ask that sends approvals by choice.
        askForAgent({
          providerId: settings.slimeProviderId,
          model: settings.slimeModel,
          approvals,
        });
      })();
    },
    [askForAgent, settings.slimeModel, settings.slimeProviderId, updateSettings],
  );

  const daemonDefaultLabel = t("settings.slime.assistant.model.daemonDefault");
  const providerOptions = useMemo(
    () => slimeBrainProviderOptions(entries, settings.slimeProviderId, daemonDefaultLabel),
    [daemonDefaultLabel, entries, settings.slimeProviderId],
  );
  const modelOptions = useMemo(
    () =>
      slimeBrainModelOptions(
        entries,
        settings.slimeProviderId,
        settings.slimeModel,
        daemonDefaultLabel,
      ),
    [daemonDefaultLabel, entries, settings.slimeModel, settings.slimeProviderId],
  );
  const brainLine = useMemo(
    () =>
      slimeBrainLine(
        slimeAgent === null ? null : slimeAgent.providerId,
        slimeAgent === null ? null : slimeAgent.model,
        // The last outcome wins over the readiness of the store: a refusal of the last ask is
        // the news, a store that answers ready is the state.
        refused ?? (slimeAgent === null ? null : slimeAgent.readiness),
        providerOptions,
        modelOptions,
        daemonDefaultLabel,
        t,
      ),
    [daemonDefaultLabel, modelOptions, providerOptions, refused, slimeAgent, t],
  );
  const providerLabel =
    providerOptions.find((option) => option.value === settings.slimeProviderId)?.label ??
    daemonDefaultLabel;
  const modelLabel =
    modelOptions.find((option) => option.value === settings.slimeModel)?.label ??
    daemonDefaultLabel;
  const changeReadSessionReplies = useCallback(
    (value: boolean) => void updateSettings({ slimeReadSessionReplies: value }),
    [updateSettings],
  );
  const changeWakeWord = useCallback(
    (value: boolean) => void updateSettings({ slimeWakeWord: value }),
    [updateSettings],
  );

  return (
    <>
      {supported ? (
        <SettingsRow
          label={t("settings.slime.assistant.model.label")}
          hint={brainLine}
          // The two pickers take their own line under the label: beside it they narrow the line
          // of the brain and read as pills set against a title.
          controlLayout="stacked"
          testID="slime-assistant-model"
        >
          <View style={assistantStyles.pickers}>
            <DropdownMenu>
              <BrainPickerButton
                label={`${t("settings.slime.assistant.model.provider")}: ${providerLabel}`}
                testID="slime-assistant-provider"
              />
              <DropdownMenuContent width={220} testID="slime-assistant-provider-menu">
                {providerOptions.map((option) => (
                  <BrainOptionRow
                    key={option.value}
                    option={option}
                    selected={option.value === settings.slimeProviderId}
                    onPick={chooseProvider}
                  />
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <BrainPickerButton
                label={`${t("settings.slime.assistant.model.model")}: ${modelLabel}`}
                testID="slime-assistant-model-picker"
              />
              <DropdownMenuContent width={220} testID="slime-assistant-model-menu">
                {modelOptions.map((option) => (
                  <BrainOptionRow
                    key={option.value}
                    option={option}
                    selected={option.value === settings.slimeModel}
                    onPick={chooseModel}
                  />
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </View>
        </SettingsRow>
      ) : null}
      <SettingsSwitch
        label={t("settings.slime.assistant.replies.label")}
        hint={t("settings.slime.assistant.replies.hint")}
        value={settings.slimeReadSessionReplies}
        onValueChange={changeReadSessionReplies}
        testID="slime-setting-read-session-replies"
      />
      <SettingsSelect<SlimeApprovals>
        label={t("settings.slime.assistant.approvals.label")}
        hint={t("settings.slime.assistant.approvals.hint")}
        value={settings.slimeApprovals}
        options={[
          { value: "full", label: t("settings.slime.assistant.approvals.full") },
          { value: "ask", label: t("settings.slime.assistant.approvals.ask") },
        ]}
        onValueChange={chooseApprovals}
        testID="slime-setting-approvals"
      />
      {/* The wake word opens the ear of the window while the Slime is shown: nothing reaches the
          Slime before its phrase is heard. Off by default. */}
      <SettingsSwitch
        label={t("settings.slime.assistant.wakeWord.label")}
        hint={t("settings.slime.assistant.wakeWord.hint")}
        value={settings.slimeWakeWord}
        onValueChange={changeWakeWord}
        testID="slime-setting-wake-word"
      />
    </>
  );
}

const assistantStyles = StyleSheet.create((theme) => ({
  // The two pickers of the brain sit side by side on the line the row gives them under its label.
  pickers: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 1,
  },
}));
