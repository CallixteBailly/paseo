import { useMutation } from "@tanstack/react-query";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/form-field";
import { FormTextInput } from "@/components/ui/form-field";
import { ProjectAddError } from "@getpaseo/client/internal/daemon-client-core";
import { useHostRuntimeStore } from "@/runtime/host-runtime";
import type { DetectedProject } from "@getpaseo/protocol/projects/types";

/**
 * The sheet that adds a project: one folder by its path, or a folder to scan whose detected
 * projects become checkboxes. The ones the daemon already knows stay out of the list, and the
 * ticked ones are registered one by one.
 */

/** What a scan answers: the projects it found, and whether it stopped before the end. */
interface ScanOutcome {
  projects: DetectedProject[];
  truncated: boolean;
}

function useAddSheetActions(input: { serverId: string; onDone: () => void }): {
  add: (path: string) => Promise<void>;
  detect: (rootPath: string) => Promise<ScanOutcome>;
  adding: boolean;
  detecting: boolean;
} {
  const runtime = useHostRuntimeStore();
  const { serverId, onDone } = input;

  const requireClient = useCallback(() => {
    const client = runtime.getClient(serverId);
    if (!client) throw new Error("projects.addSheet: no client");
    return client;
  }, [runtime, serverId]);

  const addMutation = useMutation({
    mutationFn: async (path: string): Promise<void> => {
      const client = requireClient();
      try {
        await client.addProject(path);
      } catch (error) {
        // The sentence of the daemon is English: the stable code names the failure in the app.
        if (error instanceof ProjectAddError && error.errorCode === "directory_not_found") {
          throw new Error("projects.addSheet.directoryNotFound", { cause: error });
        }
        throw new Error("projects.addSheet.addFailed", { cause: error });
      }
      onDone();
    },
  });
  const detectMutation = useMutation({
    mutationFn: async (rootPath: string): Promise<ScanOutcome> => {
      const client = requireClient();
      // The `client.projects.*` wrapper sits on `createPaseoClient`, which the app does not
      // hold: the sheet sends the same wire request through the raw method of the DaemonClient.
      const payload = await client.detectProjects(rootPath);
      // The sentence of the daemon is English: the sheet says the failure in its own words.
      if (payload.error !== null) throw new Error("projects.detect refused");
      return { projects: payload.projects, truncated: payload.truncated };
    },
  });

  return {
    add: (path) => addMutation.mutateAsync(path),
    detect: (rootPath) => detectMutation.mutateAsync(rootPath),
    adding: addMutation.isPending,
    detecting: detectMutation.isPending,
  };
}

interface ProjectsAddSheetProps {
  serverId: string;
  onClose: () => void;
}

export function ProjectsAddSheet({ serverId, onClose }: ProjectsAddSheetProps): ReactElement {
  const { t } = useTranslation();
  const [folderPath, setFolderPath] = useState("");
  const [scanRoot, setScanRoot] = useState("");
  const [detected, setDetected] = useState<DetectedProject[] | null>(null);
  const [scanTruncated, setScanTruncated] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const actions = useAddSheetActions({ serverId, onDone: onClose });

  const header: SheetHeader = useMemo(() => ({ title: t("projects.addSheet.title") }), [t]);

  const addFolder = useCallback(async () => {
    const path = folderPath.trim();
    if (path === "") return;
    setError(null);
    try {
      await actions.add(path);
    } catch (cause) {
      setError(addFailureText(cause, t));
    }
  }, [actions, folderPath, t]);

  const scanFolder = useCallback(async () => {
    const rootPath = scanRoot.trim();
    if (rootPath === "") return;
    setError(null);
    try {
      const outcome = await actions.detect(rootPath);
      setDetected(outcome.projects.filter((project) => !project.known));
      setScanTruncated(outcome.truncated);
      setTicked(new Set());
    } catch {
      // A refused scan is said in the words of the app, never in the sentence of the daemon.
      setDetected(null);
      setScanTruncated(false);
      setError(t("projects.addSheet.scanFailed"));
    }
  }, [actions, scanRoot, t]);

  const toggle = useCallback((path: string) => {
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const addSelected = useCallback(async () => {
    setError(null);
    try {
      for (const path of ticked) {
        await actions.add(path);
      }
      setDetected(null);
      setScanTruncated(false);
    } catch (cause) {
      setError(addFailureText(cause, t));
    }
  }, [actions, t, ticked]);

  const submitFolder = useCallback(() => void addFolder(), [addFolder]);
  const submitScan = useCallback(() => void scanFolder(), [scanFolder]);
  const submitSelected = useCallback(() => void addSelected(), [addSelected]);

  return (
    <AdaptiveModalSheet
      visible
      onClose={onClose}
      header={header}
      snapPoints={ADD_SHEET_SNAP_POINTS}
      desktopMaxWidth={460}
      testID="projects-add-sheet"
    >
      <View style={styles.body}>
        <Field label={t("projects.addSheet.folderLabel")} testID="projects-add-folder-field">
          <FormTextInput
            initialValue={folderPath}
            onChangeText={setFolderPath}
            placeholder={t("projects.addSheet.folderPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            testID="projects-add-folder-input"
          />
        </Field>
        <Button
          variant="secondary"
          onPress={submitFolder}
          disabled={folderPath.trim() === ""}
          loading={actions.adding}
          testID="projects-add-folder-submit"
        >
          {t("projects.addSheet.addFolder")}
        </Button>

        <Field label={t("projects.addSheet.scanLabel")} testID="projects-add-scan-field">
          <FormTextInput
            initialValue={scanRoot}
            onChangeText={setScanRoot}
            placeholder={t("projects.addSheet.folderPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            testID="projects-add-scan-input"
          />
        </Field>
        <Button
          variant="secondary"
          onPress={submitScan}
          disabled={scanRoot.trim() === ""}
          loading={actions.detecting}
          testID="projects-add-scan-submit"
        >
          {detected === null ? t("projects.addSheet.scan") : t("projects.addSheet.scanAgain")}
        </Button>

        {scanTruncated ? (
          <Text style={styles.emptyScan}>{t("projects.addSheet.scanTruncated")}</Text>
        ) : null}
        <DetectedSection
          detected={detected}
          ticked={ticked}
          toggle={toggle}
          submitting={actions.adding}
          submitSelected={submitSelected}
        />

        {error !== null ? (
          <Text style={styles.error} testID="projects-add-error">
            {error}
          </Text>
        ) : null}
      </View>
    </AdaptiveModalSheet>
  );
}

/** What the scan found: an empty line when it found nothing, else the checkboxes and their submit. */
function DetectedSection({
  detected,
  ticked,
  toggle,
  submitting,
  submitSelected,
}: {
  detected: readonly DetectedProject[] | null;
  ticked: ReadonlySet<string>;
  toggle: (path: string) => void;
  submitting: boolean;
  submitSelected: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  if (detected === null) return null;
  if (detected.length === 0) {
    return <Text style={styles.emptyScan}>{t("projects.addSheet.emptyScan")}</Text>;
  }
  return (
    <View style={styles.detected}>
      {detected.map((project) => (
        <DetectedProjectRow
          key={project.path}
          project={project}
          ticked={ticked.has(project.path)}
          toggle={toggle}
        />
      ))}
      <Button
        variant="default"
        onPress={submitSelected}
        disabled={ticked.size === 0}
        loading={submitting}
        testID="projects-add-selected-submit"
      >
        {t("projects.addSheet.addSelected", { count: ticked.size })}
      </Button>
    </View>
  );
}

function DetectedProjectRow({
  project,
  ticked,
  toggle,
}: {
  project: DetectedProject;
  ticked: boolean;
  toggle: (path: string) => void;
}): ReactElement {
  const onToggle = useCallback(() => toggle(project.path), [project.path, toggle]);
  return (
    <CheckboxRow
      checked={ticked}
      onToggle={onToggle}
      accessibilityLabel={project.name}
      testID={`projects-add-detected-${project.path}`}
    >
      <Text style={styles.detectedLabel}>{`${project.name} (${project.path})`}</Text>
    </CheckboxRow>
  );
}

/**
 * The mutation of the sheet throws an Error whose message is a translation key, so a refused
 * add is said in the words of the app and never in the sentence of the daemon.
 */
function addFailureText(cause: unknown, t: (key: string) => string): string {
  const key = cause instanceof Error ? cause.message : "";
  const known = ["projects.addSheet.directoryNotFound", "projects.addSheet.addFailed"];
  return known.includes(key) ? t(key) : t("projects.addSheet.addFailed");
}

const ADD_SHEET_SNAP_POINTS = ["70%", "90%"];

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.spacing[3],
    paddingBottom: theme.spacing[6],
  },
  detected: {
    gap: theme.spacing[2],
  },
  detectedLabel: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  emptyScan: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  error: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
}));
