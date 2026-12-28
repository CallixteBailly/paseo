import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ProjectRemoveBlockedError } from "@getpaseo/client/internal/daemon-client-core";
import type { ProjectListItem } from "@getpaseo/protocol/projects/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useHostQuery } from "@/data/host-query";
import { useHostFeature } from "@/runtime/host-features";
import {
  projectActivityLine,
  projectActivitySummary,
  projectDestinationsView,
  projectDisplayPath,
  projectHasDestinations,
  reduceRemoveConfirmation,
  type ProjectDestinationsView,
  type RemoveConfirmationEvent,
  type RemoveConfirmationState,
} from "@/projects/projects-overview-model";
import {
  useHostRuntimeConnectionStatus,
  useHostRuntimeStore,
  type HostRuntimeConnectionStatus,
} from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";
import { buildProjectPageRoute, buildSchedulesRoute } from "@/utils/host-routes";
import { openExternalUrl } from "@/utils/open-external-url";
import { ProjectsAddSheet } from "./projects-add-sheet";

/**
 * The overview of the projects of one server: a card per project in the order the server ranks
 * them, each with its destinations and its actions. A host that does not carry the projects
 * feature refuses the read, and the screen says so in its own words.
 */

const OVERVIEW_STALE_MS = 15_000;

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedSpinnerColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function projectsOverviewQueryKey(serverId: string): readonly unknown[] {
  return ["projects", "overview", serverId];
}

/** A failure the screen names in its own words: the key it reads, never a sentence of the daemon. */
interface KeyedAction {
  key: string;
}

class KeyedActionError extends Error implements KeyedAction {
  readonly key: string;
  constructor(key: string) {
    super(key);
    this.key = key;
  }
}

function useProjectOverview(serverId: string, options: { enabled: boolean } = { enabled: true }) {
  return useHostQuery({
    serverId,
    queryKey: projectsOverviewQueryKey(serverId),
    dataShape: "value",
    staleTimeMs: OVERVIEW_STALE_MS,
    refetchOnMount: "always",
    enabled: options.enabled,
    // The `client.projects.*` wrapper sits on `createPaseoClient`, which the app does not hold:
    // the screens send the same wire requests through the raw methods of the DaemonClient.
    read: async (client) => {
      const payload = await client.getProjectOverview();
      // The sentence of the daemon is English: the screen says the failure in its own words.
      if (payload.error !== null) {
        throw new Error("projects.overview refused");
      }
      return payload;
    },
  });
}

/** The line of the app for a host that is away: what it is doing, or that it is offline. */
function offlineTitleKey(status: HostRuntimeConnectionStatus): string {
  return status === "connecting" ? "devices.offline.reconnecting" : "devices.offline.hostOffline";
}

export function ProjectsOverviewScreen({ serverId }: { serverId: string }): ReactElement {
  const { t } = useTranslation();
  const connectionStatus = useHostRuntimeConnectionStatus(serverId);
  const supportsProjects = useHostFeature(serverId, "projectManagement");
  const query = useProjectOverview(serverId, { enabled: supportsProjects });
  const [addSheetOpen, setAddSheetOpen] = useState(false);

  const addPressed = useCallback(() => setAddSheetOpen(true), []);
  const addClosed = useCallback(() => setAddSheetOpen(false), []);

  return (
    <View style={styles.container} testID="projects-overview">
      <View style={styles.headerRow}>
        <Text style={styles.title}>{t("projects.title")}</Text>
        <Button variant="secondary" size="sm" onPress={addPressed} testID="projects-overview-add">
          {t("projects.actions.add")}
        </Button>
      </View>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        testID="projects-overview-scroll"
      >
        <OverviewBody
          serverId={serverId}
          query={query}
          connectionStatus={connectionStatus}
          supportsProjects={supportsProjects}
        />
      </ScrollView>
      {addSheetOpen ? <ProjectsAddSheet serverId={serverId} onClose={addClosed} /> : null}
    </View>
  );
}

function OverviewBody({
  serverId,
  query,
  connectionStatus,
  supportsProjects,
}: {
  serverId: string;
  query: ReturnType<typeof useProjectOverview>;
  connectionStatus: HostRuntimeConnectionStatus;
  supportsProjects: boolean;
}): ReactElement | null {
  const { t } = useTranslation();
  const projects = query.data?.projects ?? null;
  if (projects === null) {
    // Nothing cached: an away host shows the line of the app, a refused read its own words.
    if (connectionStatus !== "online") {
      return (
        <Alert
          variant="warning"
          title={t(offlineTitleKey(connectionStatus))}
          testID="projects-overview-offline"
        />
      );
    }
    if (!supportsProjects) {
      return (
        <Alert
          variant="warning"
          title={t("projects.updateHost")}
          testID="projects-overview-unsupported"
        />
      );
    }
    if (query.isPending) {
      return (
        <View style={styles.statusLine}>
          <ThemedLoadingSpinner size="small" uniProps={mutedSpinnerColor} />
          <Text style={styles.statusText}>{t("projects.loading")}</Text>
        </View>
      );
    }
    return (
      <Alert variant="error" title={t("projects.loadFailed")} testID="projects-overview-error" />
    );
  }
  // Cached cards stay on screen while the host is away; the actions say their own failures.
  if (projects.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyTitle}>{t("projects.empty.title")}</Text>
        <Text style={styles.emptyHint}>{t("projects.empty.hint")}</Text>
      </View>
    );
  }
  return (
    <View style={styles.cards}>
      {projects.map((project) => (
        <ProjectCard key={project.projectId} serverId={serverId} project={project} />
      ))}
    </View>
  );
}

function ProjectCard({ serverId, project }: { serverId: string; project: ProjectListItem }) {
  const { t } = useTranslation();
  const nowMs = useMemo(() => Date.now(), []);
  const activityParts = projectActivityLine(projectActivitySummary(project, nowMs), t);
  const destinations = useMemo(() => projectDestinationsView(project), [project]);
  const openProject = useCallback(() => {
    router.push(buildProjectPageRoute(serverId, project.projectId));
  }, [project.projectId, serverId]);

  return (
    <View style={styles.card} testID={`projects-overview-card-${project.projectId}`}>
      <Text style={styles.cardTitle}>{project.displayName}</Text>
      <Text style={styles.cardPath}>{projectDisplayPath(project.rootPath)}</Text>
      {project.branch !== null ? (
        <Text style={styles.cardBranch}>
          {t("projects.card.branch", { branch: project.branch })}
        </Text>
      ) : null}
      {activityParts.length > 0 ? (
        <Text style={styles.cardActivity}>{activityParts.join(" · ")}</Text>
      ) : null}
      {projectHasDestinations(destinations) ? (
        <ProjectDestinationsRow
          destinations={destinations}
          reportKindLabel={t("projects.card.reportKind")}
        />
      ) : null}
      <ProjectCardActions serverId={serverId} projectId={project.projectId} onOpen={openProject} />
    </View>
  );
}

function ProjectDestinationsRow({
  destinations,
  reportKindLabel,
}: {
  destinations: ProjectDestinationsView;
  reportKindLabel: string;
}): ReactElement {
  return (
    <View style={styles.destinations} testID="projects-overview-destinations">
      {destinations.addresses.map((address) => (
        <AddressDestination key={`address:${address.url}`} address={address} />
      ))}
      {destinations.servers.map((server) => (
        <ServerDestination key={`server:${server.port}`} server={server} />
      ))}
      {destinations.reports.map((report) => (
        <ReportDestination
          key={`report:${report.scheduleId}`}
          report={report}
          reportKindLabel={reportKindLabel}
        />
      ))}
    </View>
  );
}

/** One address the folder keeps or declares, opened in the browser. */
function AddressDestination({
  address,
}: {
  address: ProjectDestinationsView["addresses"][number];
}): ReactElement {
  const onPress = useCallback(() => {
    void openExternalUrl(address.url);
  }, [address.url]);
  return (
    <DestinationButton label={address.label} accessibilityLabel={address.url} onPress={onPress} />
  );
}

/** One server that listens from the folder, opened at its own local address. */
function ServerDestination({
  server,
}: {
  server: ProjectDestinationsView["servers"][number];
}): ReactElement {
  const onPress = useCallback(() => {
    void openExternalUrl(server.url);
  }, [server.url]);
  return (
    <DestinationButton
      label={server.url.slice("http://".length)}
      accessibilityLabel={server.url}
      onPress={onPress}
    />
  );
}

/**
 * The report of a routine opens the Schedules screen for now: the page of a routine is a route
 * the routines part of this plan adds, and the destination moves to it then.
 */
function ReportDestination({
  report,
  reportKindLabel,
}: {
  report: ProjectDestinationsView["reports"][number];
  reportKindLabel: string;
}): ReactElement {
  const onPress = useCallback(() => {
    router.push(buildSchedulesRoute());
  }, []);
  return (
    <DestinationButton
      label={`${reportKindLabel}: ${report.title}`}
      accessibilityLabel={report.title}
      onPress={onPress}
    />
  );
}

function DestinationButton({
  label,
  accessibilityLabel,
  onPress,
}: {
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}): ReactElement {
  return (
    <Button
      variant="outline"
      size="sm"
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      style={styles.destination}
    >
      {label}
    </Button>
  );
}

function ProjectCardActions({
  serverId,
  projectId,
  onOpen,
}: {
  serverId: string;
  projectId: string;
  onOpen: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const runtime = useHostRuntimeStore();
  const [confirmation, setConfirmation] = useState<RemoveConfirmationState>({ stage: "idle" });

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["projects"] });
  }, [queryClient]);

  const [revealNote, setRevealNote] = useState<string | null>(null);

  const revealMutation = useMutation({
    mutationFn: async (): Promise<boolean> => {
      const client = runtime.getClient(serverId);
      if (!client) throw new KeyedActionError("common.errors.daemonClientUnavailable");
      const payload = await client.revealProject(projectId);
      // The sentence of the daemon is English: the screen says the failure in its own words.
      if (payload.error !== null) throw new KeyedActionError("projects.actions.revealFailed");
      return payload.existed;
    },
    onSuccess: (existed) => {
      setRevealNote(existed ? null : t("projects.actions.revealFolderMissing"));
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (): Promise<void> => {
      const client = runtime.getClient(serverId);
      if (!client) throw new KeyedActionError("common.errors.daemonClientUnavailable");
      try {
        await client.removeProject(projectId);
      } catch (cause) {
        if (cause instanceof ProjectRemoveBlockedError) {
          throw new KeyedActionError("projects.actions.removeBlocked");
        }
        throw cause;
      }
    },
    onSettled: invalidate,
  });

  // The steps of the confirmation are the model's; the card only renders the stage it names.
  const sendConfirmation = useCallback(
    (event: RemoveConfirmationEvent) => {
      const outcome = reduceRemoveConfirmation(confirmation, event);
      setConfirmation(outcome.next);
      if (outcome.remove) {
        setRevealNote(null);
        removeMutation.mutate();
      }
    },
    [confirmation, removeMutation],
  );

  const startReveal = useCallback(() => {
    setRevealNote(null);
    revealMutation.mutate();
  }, [revealMutation]);

  const askRemove = useCallback(() => sendConfirmation("ask"), [sendConfirmation]);
  const confirmRemove = useCallback(() => sendConfirmation("confirm"), [sendConfirmation]);
  const cancelRemove = useCallback(() => sendConfirmation("cancel"), [sendConfirmation]);

  return (
    <View style={styles.actions}>
      {confirmation.stage === "confirming" ? (
        <>
          <Text style={styles.confirmNote}>{t("projects.actions.removeConfirmNote")}</Text>
          <View style={styles.actionRow}>
            <Button
              variant="destructive"
              size="sm"
              onPress={confirmRemove}
              loading={removeMutation.isPending}
              testID="projects-overview-remove-confirm"
            >
              {t("projects.actions.removeConfirm")}
            </Button>
            <Button variant="secondary" size="sm" onPress={cancelRemove}>
              {t("projects.actions.cancel")}
            </Button>
          </View>
        </>
      ) : (
        <View style={styles.actionRow}>
          <Button variant="outline" size="sm" onPress={onOpen} testID="projects-overview-open">
            {t("projects.actions.open")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onPress={startReveal}
            loading={revealMutation.isPending}
            testID="projects-overview-reveal"
          >
            {t("projects.actions.reveal")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onPress={askRemove}
            textStyle={styles.removeText}
            style={styles.removeAction}
            testID="projects-overview-remove"
          >
            {t("projects.actions.remove")}
          </Button>
        </View>
      )}
      {revealMutation.isError ? (
        <Text style={styles.actionError}>
          {revealMutation.error instanceof KeyedActionError
            ? t(revealMutation.error.key)
            : t("projects.actions.revealFailed")}
        </Text>
      ) : null}
      {revealNote !== null ? <Text style={styles.actionError}>{revealNote}</Text> : null}
      {removeMutation.isError && confirmation.stage === "idle" ? (
        <Text style={styles.actionError}>
          {removeMutation.error instanceof KeyedActionError
            ? t(removeMutation.error.key)
            : t("projects.actions.removeFailed")}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    paddingHorizontal: theme.spacing[4],
    gap: theme.spacing[3],
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    paddingTop: theme.spacing[3],
  },
  title: {
    fontSize: theme.fontSize.lg,
    color: theme.colors.foreground,
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  statusText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  empty: {
    gap: theme.spacing[1],
  },
  emptyTitle: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  emptyHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
  },
  cards: {
    gap: theme.spacing[3],
  },
  card: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[1.5],
  },
  cardTitle: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  cardPath: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  cardBranch: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  cardActivity: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  destinations: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    paddingTop: theme.spacing[1],
  },
  destination: {
    alignSelf: "flex-start",
  },
  actions: {
    gap: theme.spacing[2],
    paddingTop: theme.spacing[1],
  },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  removeAction: {
    // The removal stands apart from the other actions of the card.
    marginLeft: theme.spacing[4],
  },
  removeText: {
    color: theme.colors.statusDanger,
  },
  confirmNote: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  actionError: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
}));
