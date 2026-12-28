import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { ProjectLink } from "@getpaseo/protocol/projects/types";
import type {
  ProjectNote,
  ProjectSettings,
  ProjectSettingsPatch,
  ProjectSkillScope,
} from "@getpaseo/protocol/projects/settings-schema";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { useHostQuery } from "@/data/host-query";
import { KeyedActionError, keyedActionKey } from "@/projects/keyed-action-error";
import {
  configurationDraftOf,
  configurationNoteFromInput,
  configurationPatch,
  configurationPatchIsEmpty,
  configurationRefusalKey,
  orderPreviewView,
  type OrderPreviewBlockView,
  type ProjectConfigurationDraft,
} from "@/projects/project-configuration-model";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeConnectionStatus, useHostRuntimeStore } from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";
import { confirmDialog } from "@/utils/confirm-dialog";

/**
 * The configuration tab of a project: what an agent working there is told before each order.
 * A change the daemon refuses is said in the words of the app, and the form keeps the values as
 * they stood. A host that does not carry `projectConfiguration` names the update it needs.
 */

const CONFIGURATION_STALE_MS = 30_000;

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedSpinnerColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function configurationQueryKey(serverId: string, projectId: string): readonly unknown[] {
  return ["projects", "configuration", serverId, projectId];
}

function useProjectSettings(serverId: string, projectId: string, options: { enabled: boolean }) {
  return useHostQuery({
    serverId,
    queryKey: [...configurationQueryKey(serverId, projectId), "settings"],
    dataShape: "value",
    staleTimeMs: CONFIGURATION_STALE_MS,
    refetchOnMount: "always",
    enabled: options.enabled,
    // The `client.projects.*` wrapper sits on `createPaseoClient`, which the app does not hold:
    // the screens send the same wire requests through the raw methods of the DaemonClient.
    read: async (client) => {
      const payload = await client.getProjectSettings(projectId);
      // The sentence of the daemon is English: the screen says the failure in its own words.
      if (payload.error !== null || payload.settings === null) {
        throw new Error("projects.settings refused");
      }
      return payload.settings;
    },
  });
}

function useProjectNotes(serverId: string, projectId: string, options: { enabled: boolean }) {
  return useHostQuery({
    serverId,
    queryKey: [...configurationQueryKey(serverId, projectId), "notes"],
    dataShape: "value",
    staleTimeMs: CONFIGURATION_STALE_MS,
    refetchOnMount: "always",
    enabled: options.enabled,
    read: async (client) => {
      const payload = await client.listProjectNotes(projectId);
      if (payload.error !== null) {
        throw new Error("projects.notes refused");
      }
      return payload.notes;
    },
  });
}

export function ProjectConfigurationScreen({
  serverId,
  projectId,
}: {
  serverId: string;
  projectId: string;
}): ReactElement {
  const { t } = useTranslation();
  const connectionStatus = useHostRuntimeConnectionStatus(serverId);
  const supportsConfiguration = useHostFeature(serverId, "projectConfiguration");
  const settings = useProjectSettings(serverId, projectId, {
    enabled: supportsConfiguration,
  });
  const notes = useProjectNotes(serverId, projectId, { enabled: supportsConfiguration });

  if (settings.data === undefined || notes.data === undefined) {
    // Nothing cached: an away host shows the line of the app, a refused read its own words.
    if (connectionStatus !== "online") {
      return (
        <Alert
          variant="warning"
          title={t(
            connectionStatus === "connecting"
              ? "devices.offline.reconnecting"
              : "devices.offline.hostOffline",
          )}
          testID="project-configuration-offline"
        />
      );
    }
    if (!supportsConfiguration) {
      return (
        <Alert
          variant="warning"
          title={t("projects.configuration.updateHost")}
          testID="project-configuration-unsupported"
        />
      );
    }
    if (settings.isPending || notes.isPending) {
      return (
        <View style={styles.statusLine}>
          <ThemedLoadingSpinner size="small" uniProps={mutedSpinnerColor} />
          <Text style={styles.mutedLine}>{t("projects.loading")}</Text>
        </View>
      );
    }
    return (
      <Alert
        variant="error"
        title={t("projects.configuration.loadFailed")}
        testID="project-configuration-error"
      />
    );
  }

  return (
    <ConfigurationBody
      serverId={serverId}
      projectId={projectId}
      settings={settings.data}
      notes={notes.data}
    />
  );
}

function ConfigurationBody({
  serverId,
  projectId,
  settings,
  notes,
}: {
  serverId: string;
  projectId: string;
  settings: ProjectSettings;
  notes: readonly ProjectNote[];
}): ReactElement {
  const providers = useProviderEntries(serverId, { enabled: true });
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const runtime = useHostRuntimeStore();
  const [draft, setDraft] = useState<ProjectConfigurationDraft>(() =>
    configurationDraftOf(settings),
  );
  const [scope, setScope] = useState<ProjectSkillScope>(settings.skillScope);
  const [notice, setNotice] = useState<string | null>(null);

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: configurationQueryKey(serverId, projectId) });
  }, [projectId, queryClient, serverId]);

  const saveMutation = useMutation({
    mutationFn: async (patch: ProjectSettingsPatch): Promise<void> => {
      const client = runtime.getClient(serverId);
      if (!client) throw new Error("projects.configuration: no client");
      const payload = await client.patchProjectSettings(projectId, patch);
      if (payload.error !== null) throw new Error("projects.configuration failed");
      // The sentence of the daemon is English: the stable reason names the failure in the app.
      if (payload.refused !== null || payload.settings === null) {
        throw new KeyedActionError(
          payload.refused !== null
            ? configurationRefusalKey(payload.refused)
            : "projects.configuration.saveFailed",
        );
      }
    },
    onSuccess: () => {
      setNotice(null);
      invalidate();
    },
    onError: (cause) => {
      setNotice(keyedActionKey(cause, t("projects.configuration.saveFailed")));
      // The change stood refused: the form keeps the values as they stood before it.
      setDraft(configurationDraftOf(settings));
      setScope(settings.skillScope);
    },
  });

  const draftUpdated = useCallback((next: Partial<ProjectConfigurationDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setNotice(null);
  }, []);

  const applyScope = useCallback((next: ProjectSkillScope) => {
    setScope(next);
    setNotice(null);
  }, []);

  const setBriefing = useCallback(
    (briefing: boolean) => draftUpdated({ briefing }),
    [draftUpdated],
  );

  const patch = useMemo(
    () => configurationPatch(configurationDraftOf(settings), draft),
    [draft, settings],
  );
  const canSave = !configurationPatchIsEmpty(patch) && !saveMutation.isPending;

  const save = useCallback(() => {
    saveMutation.mutate(patch);
  }, [patch, saveMutation]);

  return (
    <View style={styles.body} testID="project-configuration">
      {notice !== null ? (
        <Alert variant="warning" title={notice} testID="project-configuration-notice" />
      ) : null}

      <ConfigurationFields draft={draft} onDraft={draftUpdated} providers={providers} />

      <LinksSection draft={draft} onDraft={draftUpdated} />

      <SkillScopeSection
        serverId={serverId}
        projectId={projectId}
        scope={scope}
        onScope={applyScope}
      />

      <BriefingRow value={draft.briefing} onValue={setBriefing} />

      <NotesSection
        serverId={serverId}
        projectId={projectId}
        notes={notes}
        runtime={runtime}
        invalidate={invalidate}
        onNotice={setNotice}
      />

      <OrderPreviewSection serverId={serverId} projectId={projectId} />

      <View style={styles.saveRow}>
        <Button
          variant="default"
          onPress={save}
          disabled={!canSave}
          loading={saveMutation.isPending}
          testID="project-configuration-save"
        >
          {t("projects.configuration.save")}
        </Button>
      </View>
    </View>
  );
}

function ConfigurationFields({
  draft,
  onDraft,
  providers,
}: {
  draft: ProjectConfigurationDraft;
  onDraft: (next: Partial<ProjectConfigurationDraft>) => void;
  providers: readonly ProviderSnapshotEntry[];
}): ReactElement {
  const { t } = useTranslation();
  const setInstructions = useCallback(
    (instructions: string) => onDraft({ instructions }),
    [onDraft],
  );
  const setBusinessLogic = useCallback(
    (businessLogic: string) => onDraft({ businessLogic }),
    [onDraft],
  );
  const setDataSchema = useCallback((dataSchema: string) => onDraft({ dataSchema }), [onDraft]);
  const setDefaultProvider = useCallback(
    (defaultProvider: string) => onDraft({ defaultProvider }),
    [onDraft],
  );
  const setProductionBranch = useCallback(
    (branch: string) => onDraft({ productionBranch: branch.trim() || null }),
    [onDraft],
  );
  return (
    <View style={styles.card}>
      <Field
        label={t("projects.configuration.instructions")}
        testID="project-configuration-instructions"
      >
        <FormTextInput
          multiline
          initialValue={draft.instructions}
          onChangeText={setInstructions}
          testID="project-configuration-instructions-input"
        />
      </Field>
      <Field
        label={t("projects.configuration.businessLogic")}
        testID="project-configuration-business-logic"
      >
        <FormTextInput
          multiline
          initialValue={draft.businessLogic}
          onChangeText={setBusinessLogic}
          testID="project-configuration-business-logic-input"
        />
      </Field>
      <Field
        label={t("projects.configuration.dataSchema")}
        testID="project-configuration-data-schema"
      >
        <FormTextInput
          multiline
          initialValue={draft.dataSchema}
          onChangeText={setDataSchema}
          testID="project-configuration-data-schema-input"
        />
      </Field>
      <ProviderField
        value={draft.defaultProvider}
        onValue={setDefaultProvider}
        providers={providers}
      />
      <Field
        label={t("projects.configuration.productionBranch")}
        testID="project-configuration-branch"
      >
        <FormTextInput
          initialValue={draft.productionBranch ?? ""}
          onChangeText={setProductionBranch}
          autoCapitalize="none"
          autoCorrect={false}
          testID="project-configuration-branch-input"
        />
      </Field>
    </View>
  );
}

/** The default provider, picked among the providers the host has. */
function ProviderField({
  value,
  onValue,
  providers,
}: {
  value: string | null;
  /** A pick hands a provider name; the picker never clears it here. */
  onValue: (provider: string) => void;
  providers: readonly ProviderSnapshotEntry[];
}): ReactElement {
  const { t } = useTranslation();
  const options = useMemo<SelectFieldOption<string>[]>(
    () =>
      providers.map((entry) => ({
        id: entry.provider,
        value: entry.provider,
        label: entry.provider,
        testID: `project-configuration-provider-${entry.provider}`,
      })),
    [providers],
  );
  return (
    <SelectField
      label={t("projects.configuration.defaultProvider")}
      value={value}
      selectedDisplay={null}
      options={options}
      onChange={onValue}
      placeholder={t("projects.configuration.providerPlaceholder")}
      emptyText={t("projects.configuration.noProviders")}
      testID="project-configuration-provider"
      field={false}
    />
  );
}

/** The providers the host has, read once per mount of the tab. */
function useProviderEntries(
  serverId: string,
  options: { enabled: boolean },
): readonly ProviderSnapshotEntry[] {
  const query = useHostQuery({
    serverId,
    queryKey: ["projects", "configuration", "providers", serverId],
    dataShape: "value",
    staleTimeMs: 60_000,
    enabled: options.enabled,
    read: async (client) => {
      const payload = await client.getProvidersSnapshot();
      return payload.entries?.filter((entry) => entry.enabled) ?? [];
    },
  });
  return useMemo(() => query.data ?? [], [query.data]);
}

function LinksSection({
  draft,
  onDraft,
}: {
  draft: ProjectConfigurationDraft;
  onDraft: (next: Partial<ProjectConfigurationDraft>) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const trimmedUrl = url.trim();
  const urlIsWeb = /^https?:\/\/\S+$/i.test(trimmedUrl);

  const add = useCallback(() => {
    if (label.trim() === "" || !urlIsWeb) return;
    onDraft({
      links: [...draft.links, { id: `draft-${Date.now()}`, label: label.trim(), url: trimmedUrl }],
    });
    setLabel("");
    setUrl("");
  }, [draft.links, label, onDraft, trimmedUrl, urlIsWeb]);

  const remove = useCallback(
    (id: string) => {
      onDraft({ links: draft.links.filter((link) => link.id !== id) });
    },
    [draft.links, onDraft],
  );

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t("projects.configuration.links")}</Text>
      {draft.links.length === 0 ? (
        <Text style={styles.mutedLine}>{t("projects.configuration.noLinks")}</Text>
      ) : (
        draft.links.map((link) => (
          <ConfigurationLinkRow key={link.id} link={link} onRemove={remove} />
        ))
      )}
      <Field
        label={t("projects.configuration.linkLabel")}
        testID="project-configuration-link-label"
      >
        <FormTextInput
          initialValue={label}
          onChangeText={setLabel}
          testID="project-configuration-link-label-input"
        />
      </Field>
      <Field
        label={t("projects.configuration.linkUrl")}
        error={
          url.trim() !== "" && !urlIsWeb ? t("projects.configuration.linkUrlInvalid") : undefined
        }
        testID="project-configuration-link-url"
      >
        <FormTextInput
          initialValue={url}
          onChangeText={setUrl}
          autoCapitalize="none"
          autoCorrect={false}
          testID="project-configuration-link-url-input"
        />
      </Field>
      <Button
        variant="secondary"
        size="sm"
        onPress={add}
        disabled={label.trim() === "" || !urlIsWeb}
        testID="project-configuration-link-add"
      >
        {t("projects.configuration.linkAdd")}
      </Button>
    </View>
  );
}

function ConfigurationLinkRow({
  link,
  onRemove,
}: {
  link: ProjectLink;
  onRemove: (id: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const remove = useCallback(() => onRemove(link.id), [link.id, onRemove]);
  return (
    <View style={styles.linkRow}>
      <View style={styles.linkMain}>
        <Text style={styles.listRowText}>{link.label}</Text>
        <Text style={styles.mutedLine}>{link.url}</Text>
      </View>
      <Button
        variant="outline"
        size="sm"
        onPress={remove}
        testID={`project-configuration-link-remove-${link.id}`}
      >
        {t("projects.configuration.remove")}
      </Button>
    </View>
  );
}

function SkillScopeSection({
  serverId,
  projectId,
  scope,
  onScope,
}: {
  serverId: string;
  projectId: string;
  scope: ProjectSkillScope;
  onScope: (scope: ProjectSkillScope) => void;
}): ReactElement {
  const { t } = useTranslation();
  const runtime = useHostRuntimeStore();
  const [frameworks, setFrameworks] = useState<readonly string[] | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  const applyFolderScope = useMutation({
    mutationFn: async (): Promise<{ scope: ProjectSkillScope; frameworks: readonly string[] }> => {
      const client = runtime.getClient(serverId);
      if (!client) throw new Error("projects.skills: no client");
      const read = await client.getProjectFolderSkillScope(projectId);
      if (read.error !== null || read.scope === null) {
        throw new Error("projects.skills refused");
      }
      // The scope of the folder is applied by hand, so the owner sees it before it stands.
      const payload = await client.configureProjectSkills(projectId, read.scope);
      if (payload.error !== null || payload.scope === null) {
        throw new KeyedActionError(
          payload.refused !== null
            ? configurationRefusalKey(payload.refused)
            : "projects.configuration.readFolderFailed",
        );
      }
      return { scope: payload.scope, frameworks: read.frameworks };
    },
    onSuccess: ({ scope: applied, frameworks: found }) => {
      setScopeError(null);
      setFrameworks(found);
      onScope(applied);
    },
    onError: (cause) => {
      setFrameworks(null);
      setScopeError(keyedActionKey(cause, t("projects.configuration.readFolderFailed")));
    },
  });

  const readFolder = useCallback(() => {
    setReading(true);
    applyFolderScope.mutate(undefined, { onSettled: () => setReading(false) });
  }, [applyFolderScope]);

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t("projects.configuration.skills")}</Text>
      <Text style={styles.mutedLine}>
        {t("projects.configuration.skillsSummary", {
          skills: scope.skills.length,
          excluded: scope.excluded.length,
        })}
      </Text>
      {frameworks !== null ? (
        <Text style={styles.mutedLine}>
          {t("projects.configuration.frameworksFound", { frameworks: frameworks.join(", ") })}
        </Text>
      ) : null}
      {scopeError !== null ? <Text style={styles.actionError}>{scopeError}</Text> : null}
      <Button
        variant="secondary"
        size="sm"
        onPress={readFolder}
        loading={reading}
        testID="project-configuration-read-folder"
      >
        {t("projects.configuration.readFolder")}
      </Button>
    </View>
  );
}

function BriefingRow({
  value,
  onValue,
}: {
  value: boolean;
  onValue: (briefing: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.card}>
      <View style={styles.briefingRow}>
        <View style={styles.linkMain}>
          <Text style={styles.listRowText}>{t("projects.configuration.briefing")}</Text>
          <Text style={styles.mutedLine}>{t("projects.configuration.briefingHint")}</Text>
        </View>
        <Switch
          value={value}
          onValueChange={onValue}
          testID="project-configuration-briefing"
          accessibilityLabel={t("projects.configuration.briefing")}
        />
      </View>
    </View>
  );
}

function NotesSection({
  serverId,
  projectId,
  notes,
  runtime,
  invalidate,
  onNotice,
}: {
  serverId: string;
  projectId: string;
  notes: readonly ProjectNote[];
  runtime: ReturnType<typeof useHostRuntimeStore>;
  invalidate: () => void;
  onNotice: (notice: string | null) => void;
}): ReactElement {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);

  const addNote = useMutation({
    mutationFn: async (text: string): Promise<void> => {
      const client = runtime.getClient(serverId);
      if (!client) throw new Error("projects.notes: no client");
      const payload = await client.addProjectNote(projectId, text);
      if (payload.error !== null) throw new Error("projects.notes failed");
      // The sentence of the daemon is English: the stable reason names the failure in the app.
      if (payload.refused !== null) {
        throw new KeyedActionError(configurationRefusalKey(payload.refused));
      }
    },
    onSuccess: () => {
      setDraft("");
      setNoteError(null);
      onNotice(null);
      invalidate();
    },
    onError: (cause) => {
      setNoteError(keyedActionKey(cause, t("projects.configuration.noteAddFailed")));
    },
  });

  const removeNote = useMutation({
    mutationFn: async (noteId: string): Promise<void> => {
      const client = runtime.getClient(serverId);
      if (!client) throw new Error("projects.notes: no client");
      const payload = await client.removeProjectNote(projectId, noteId);
      if (payload.error !== null) throw new Error("projects.notes failed");
    },
    onSuccess: () => invalidate(),
  });

  const clearAll = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: t("projects.configuration.notesClearTitle"),
      message: t("projects.configuration.notesClearMessage"),
      confirmLabel: t("projects.configuration.notesClear"),
      destructive: true,
    });
    if (!confirmed) return;
    const client = runtime.getClient(serverId);
    if (!client) return;
    await client.clearProjectNotes(projectId);
    invalidate();
  }, [invalidate, projectId, runtime, serverId, t]);

  const removeOne = useCallback((noteId: string) => removeNote.mutate(noteId), [removeNote]);

  const submitNote = useCallback(() => {
    const outcome = configurationNoteFromInput(draft);
    if (!outcome.ok) {
      setNoteError(t("projects.configuration.noteEmpty"));
      return;
    }
    setNoteError(null);
    addNote.mutate(outcome.text);
  }, [addNote, draft, t]);

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t("projects.configuration.notes")}</Text>
      <Text style={styles.mutedLine}>{t("projects.configuration.notesHint")}</Text>
      {notes.length === 0 ? (
        <Text style={styles.mutedLine}>{t("projects.configuration.noNotes")}</Text>
      ) : (
        notes.map((note) => <ConfigurationNoteRow key={note.id} note={note} onRemove={removeOne} />)
      )}
      <Field
        label={t("projects.configuration.noteAdd")}
        error={noteError ?? undefined}
        testID="project-configuration-note"
      >
        <FormTextInput
          multiline
          initialValue={draft}
          onChangeText={setDraft}
          testID="project-configuration-note-input"
        />
      </Field>
      <View style={styles.actionRow}>
        <Button
          variant="secondary"
          size="sm"
          onPress={submitNote}
          loading={addNote.isPending}
          testID="project-configuration-note-add"
        >
          {t("projects.configuration.noteAdd")}
        </Button>
        <Button variant="outline" size="sm" onPress={clearAll}>
          {t("projects.configuration.notesClear")}
        </Button>
      </View>
    </View>
  );
}

function ConfigurationNoteRow({
  note,
  onRemove,
}: {
  note: ProjectNote;
  onRemove: (noteId: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const remove = useCallback(() => onRemove(note.id), [note.id, onRemove]);
  return (
    <View style={styles.linkRow}>
      <Text style={styles.listRowText}>{note.text}</Text>
      <Button
        variant="outline"
        size="sm"
        onPress={remove}
        testID={`project-configuration-note-remove-${note.id}`}
      >
        {t("projects.configuration.remove")}
      </Button>
    </View>
  );
}

function OrderPreviewSection({
  serverId,
  projectId,
}: {
  serverId: string;
  projectId: string;
}): ReactElement {
  const { t } = useTranslation();
  const runtime = useHostRuntimeStore();
  const [order, setOrder] = useState("");
  const [preview, setPreview] = useState<ReturnType<typeof orderPreviewView> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const previewMutation = useMutation({
    mutationFn: async (text: string) => {
      const client = runtime.getClient(serverId);
      if (!client) throw new Error("projects.preview: no client");
      const payload = await client.previewProjectOrder(projectId, text);
      if (payload.error !== null || payload.preview === null) {
        throw new Error("projects.preview refused");
      }
      return payload.preview;
    },
    onSuccess: (value) => {
      setError(null);
      setPreview(orderPreviewView(value));
    },
    onError: () => {
      setPreview(null);
      setError(t("projects.configuration.previewFailed"));
    },
  });

  const run = useCallback(() => {
    if (order.trim() === "") return;
    previewMutation.mutate(order.trim());
  }, [order, previewMutation]);

  const blocks = preview?.blocks ?? [];
  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t("projects.configuration.preview")}</Text>
      <Text style={styles.mutedLine}>{t("projects.configuration.previewHint")}</Text>
      <Field
        label={t("projects.configuration.previewField")}
        testID="project-configuration-preview"
      >
        <FormTextInput
          multiline
          initialValue={order}
          onChangeText={setOrder}
          testID="project-configuration-preview-input"
        />
      </Field>
      <Button
        variant="secondary"
        size="sm"
        onPress={run}
        loading={previewMutation.isPending}
        disabled={order.trim() === ""}
        testID="project-configuration-preview-run"
      >
        {t("projects.configuration.previewRun")}
      </Button>
      {error !== null ? <Text style={styles.actionError}>{error}</Text> : null}
      {preview !== null ? (
        <View style={styles.previewCard}>
          <Text style={styles.listRowText}>{preview.prompt}</Text>
          {blocks.map((block: OrderPreviewBlockView) => (
            <View key={block.key} style={styles.previewBlock}>
              <Text style={styles.mutedLine}>{block.text}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.spacing[3],
    paddingBottom: theme.spacing[6],
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  mutedLine: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  sectionTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  card: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  linkMain: {
    flex: 1,
    gap: theme.spacing[0.5],
  },
  listRowText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  briefingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  actionError: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
  saveRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  previewCard: {
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[2],
    gap: theme.spacing[1],
  },
  previewBlock: {
    paddingVertical: theme.spacing[0.5],
  },
}));
