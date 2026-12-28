import { useRouter } from "expo-router";
import { useCallback, useState, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { ProjectInspection, ProjectJournalEntry } from "@getpaseo/protocol/projects/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useHostQuery } from "@/data/host-query";
import { useHostFeature } from "@/runtime/host-features";
import {
  useHostRuntimeConnectionStatus,
  type HostRuntimeConnectionStatus,
} from "@/runtime/host-runtime";
import {
  projectInspectionView,
  type InspectionListView,
  type ProjectInspectionView,
} from "@/projects/project-inspection-model";
import {
  journalEntryStatusKey,
  journalIsEmpty,
  projectJournalView,
  type JournalSectionKey,
  type JournalSectionView,
} from "@/projects/project-journal-model";
import type { Theme } from "@/styles/theme";
import { ProjectConfigurationScreen } from "@/screens/projects/project-configuration-screen";
import { SkillDescription } from "@/screens/projects/skill-description";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { buildProjectsRoute } from "@/utils/host-routes";
import { formatTimeAgo } from "@/utils/time";

/**
 * The page of a project: its journal, its inspection, and the configuration tab, whose form is
 * not built yet. A host that does not carry the projects feature refuses the reads, and the
 * screen says so in its own words.
 */

const PAGE_STALE_MS = 15_000;

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedSpinnerColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

type PageTab = "journal" | "configuration" | "inspection";

const PAGE_TABS: readonly { value: PageTab; labelKey: string }[] = [
  { value: "journal", labelKey: "projects.page.tabs.journal" },
  { value: "configuration", labelKey: "projects.page.tabs.configuration" },
  { value: "inspection", labelKey: "projects.page.tabs.inspection" },
];

function useProjectJournal(serverId: string, projectId: string, options: { enabled: boolean }) {
  return useHostQuery({
    serverId,
    queryKey: ["projects", "page", serverId, projectId, "journal"],
    dataShape: "value",
    staleTimeMs: PAGE_STALE_MS,
    refetchOnMount: "always",
    enabled: options.enabled,
    // The `client.projects.*` wrapper sits on `createPaseoClient`, which the app does not
    // hold: the screens send the same wire requests through the raw methods of the DaemonClient.
    read: async (client) => {
      const payload = await client.getProjectJournal(projectId);
      // The sentence of the daemon is English: the screen says the failure in its own words.
      if (payload.error !== null || payload.journal === null) {
        throw new Error("projects.journal refused");
      }
      return payload.journal;
    },
  });
}

function useProjectInspection(serverId: string, projectId: string, options: { enabled: boolean }) {
  return useHostQuery({
    serverId,
    queryKey: ["projects", "page", serverId, projectId, "inspection"],
    dataShape: "value",
    staleTimeMs: PAGE_STALE_MS,
    refetchOnMount: "always",
    enabled: options.enabled,
    read: async (client) => {
      const payload = await client.getProjectInspection(projectId);
      if (payload.error !== null || payload.inspection === null) {
        throw new Error("projects.inspection refused");
      }
      return payload.inspection;
    },
  });
}

export function ProjectPageScreen({
  serverId,
  projectId,
}: {
  serverId: string;
  projectId: string;
}): ReactElement {
  const { t } = useTranslation();
  const router = useRouter();
  const connectionStatus = useHostRuntimeConnectionStatus(serverId);
  const supportsProjects = useHostFeature(serverId, "projectManagement");
  const inspection = useProjectInspection(serverId, projectId, {
    enabled: supportsProjects,
  });
  const [tab, setTab] = useState<PageTab>("journal");

  const title = inspection.data?.displayName ?? projectId;
  // The page can open cold, with no route to go back to: the list of the projects stands in.
  const goBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.push(buildProjectsRoute());
  }, [router]);

  return (
    <View style={styles.container} testID="project-page">
      <View style={styles.headerRow}>
        <Button variant="ghost" size="sm" onPress={goBack} testID="project-page-back">
          {t("projects.page.back")}
        </Button>
        <Text style={styles.title}>{title}</Text>
      </View>
      <SegmentedControl
        options={PAGE_TABS.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
        value={tab}
        onValueChange={setTab}
        testID="project-page-tabs"
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        testID="project-page-scroll"
      >
        {tab === "journal" ? (
          <JournalTab
            serverId={serverId}
            projectId={projectId}
            connectionStatus={connectionStatus}
            supportsProjects={supportsProjects}
          />
        ) : null}
        {tab === "inspection" ? (
          <InspectionTab
            serverId={serverId}
            projectId={projectId}
            connectionStatus={connectionStatus}
            supportsProjects={supportsProjects}
          />
        ) : null}
        {tab === "configuration" ? (
          <ProjectConfigurationScreen serverId={serverId} projectId={projectId} />
        ) : null}
      </ScrollView>
    </View>
  );
}

/** The line of the app for a host that is away, or one that cannot show the projects yet. */
function ProjectReadGate({
  connectionStatus,
  supportsProjects,
}: {
  connectionStatus: HostRuntimeConnectionStatus;
  supportsProjects: boolean;
}): ReactElement | null {
  const { t } = useTranslation();
  if (connectionStatus !== "online") {
    return (
      <Alert
        variant="warning"
        title={t(
          connectionStatus === "connecting"
            ? "devices.offline.reconnecting"
            : "devices.offline.hostOffline",
        )}
        testID="project-page-offline"
      />
    );
  }
  if (!supportsProjects) {
    return (
      <Alert variant="warning" title={t("projects.updateHost")} testID="project-page-unsupported" />
    );
  }
  return null;
}

function JournalTab({
  serverId,
  projectId,
  connectionStatus,
  supportsProjects,
}: {
  serverId: string;
  projectId: string;
  connectionStatus: HostRuntimeConnectionStatus;
  supportsProjects: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const journal = useProjectJournal(serverId, projectId, { enabled: supportsProjects });
  if (journal.data === undefined) {
    // Nothing cached: an away host shows the line of the app, a refused read its own words.
    const gate = (
      <ProjectReadGate connectionStatus={connectionStatus} supportsProjects={supportsProjects} />
    );
    if (gate !== null) return gate;
    if (journal.isPending) {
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
        title={t("projects.page.journal.loadFailed")}
        testID="project-page-journal-error"
      />
    );
  }

  const view = projectJournalView(journal.data);
  if (journalIsEmpty(view)) {
    return <Text style={styles.mutedLine}>{t("projects.page.journal.empty")}</Text>;
  }
  return (
    <View style={styles.journal}>
      {view.sections.map((section) => (
        <JournalSection key={section.key} section={section} serverId={serverId} />
      ))}
      {view.moreDone ? (
        <Text style={styles.mutedLine}>{t("projects.page.journal.moreDone")}</Text>
      ) : null}
    </View>
  );
}

const SECTION_TITLE_KEYS: Record<JournalSectionKey, string> = {
  running: "projects.page.journal.running",
  waiting: "projects.page.journal.waiting",
  done: "projects.page.journal.done",
};

function JournalSection({
  section,
  serverId,
}: {
  section: JournalSectionView;
  serverId: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.journalSection}>
      <Text style={styles.sectionTitle}>{t(SECTION_TITLE_KEYS[section.key])}</Text>
      {section.entries.map((entry) => (
        <JournalRow key={entry.agentId} entry={entry} serverId={serverId} />
      ))}
    </View>
  );
}

function JournalRow({ entry, serverId }: { entry: ProjectJournalEntry; serverId: string }) {
  const { t } = useTranslation();
  const open = useCallback(() => {
    navigateToAgent({ serverId, agentId: entry.agentId, workspaceId: entry.workspaceId });
  }, [entry.agentId, entry.workspaceId, serverId]);

  return (
    <View style={styles.journalRow}>
      <View style={styles.journalRowMain}>
        <Text style={styles.listRowText}>{entry.title ?? t("projects.page.untitledRun")}</Text>
        <Text style={styles.mutedLine}>
          {[entry.workspaceName, entry.provider, t(journalEntryStatusKey(entry.status))]
            .filter((part) => part !== null && part !== "")
            .join(" · ")}
        </Text>
      </View>
      <Button
        variant="outline"
        size="sm"
        onPress={open}
        accessibilityLabel={t("projects.page.journal.open")}
      >
        {t("projects.page.journal.open")}
      </Button>
    </View>
  );
}

function InspectionTab({
  serverId,
  projectId,
  connectionStatus,
  supportsProjects,
}: {
  serverId: string;
  projectId: string;
  connectionStatus: HostRuntimeConnectionStatus;
  supportsProjects: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const inspection = useProjectInspection(serverId, projectId, {
    enabled: supportsProjects,
  });
  if (inspection.data === undefined) {
    // Nothing cached: an away host shows the line of the app, a refused read its own words.
    const gate = (
      <ProjectReadGate connectionStatus={connectionStatus} supportsProjects={supportsProjects} />
    );
    if (gate !== null) return gate;
    if (inspection.isPending) {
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
        title={t("projects.page.inspection.loadFailed")}
        testID="project-page-inspection-error"
      />
    );
  }

  const view = projectInspectionView(inspection.data);
  if (!view.folderExists) {
    return <Text style={styles.mutedLine}>{t("projects.page.inspection.folderMissing")}</Text>;
  }
  return (
    <View style={styles.inspection}>
      <InspectionSummary view={view} />
      <InspectionWorkspaces view={view.workspaces} />
      <InspectionAgents view={view.agents} />
      <InspectionSkills view={view.skills} />
      <InspectionFrameworks view={view.frameworks} />
      {view.kind === "git" ? (
        <Text style={styles.mutedLine}>{t("projects.page.inspection.kindGit")}</Text>
      ) : (
        <Text style={styles.mutedLine}>{t("projects.page.inspection.kindNonGit")}</Text>
      )}
    </View>
  );
}

function InspectionSummary({ view }: { view: ProjectInspectionView }): ReactElement {
  const { t } = useTranslation();
  const updatedAt = new Date(view.updatedAt);
  const updatedLabel = Number.isNaN(updatedAt.getTime()) ? "" : formatTimeAgo(updatedAt);
  return (
    <View style={styles.card}>
      <Text style={styles.summaryPath}>{view.displayPath}</Text>
      <Text style={styles.mutedLine}>
        {t("projects.page.inspection.updated", { at: updatedLabel })}
      </Text>
    </View>
  );
}

function InspectionWorkspaces({
  view,
}: {
  view: InspectionListView<ProjectInspection["workspaces"][number]>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <InspectionList
      titleKey="projects.page.inspection.workspaces"
      emptyKey="projects.page.inspection.emptyList"
      view={view}
    >
      {view.shown.map((workspace) => (
        <Text key={workspace.workspaceId} style={styles.listRowText}>
          {[
            workspace.displayName,
            workspace.branch,
            workspace.archived ? t("projects.page.inspection.archived") : null,
          ]
            .filter((part) => part !== null && part !== undefined && part !== "")
            .join(" · ")}
        </Text>
      ))}
    </InspectionList>
  );
}

function InspectionAgents({
  view,
}: {
  view: InspectionListView<ProjectInspection["agents"][number]>;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <InspectionList
      titleKey="projects.page.inspection.agents"
      emptyKey="projects.page.inspection.emptyList"
      view={view}
    >
      {view.shown.map((agent) => (
        <Text key={agent.agentId} style={styles.listRowText}>
          {[
            agent.title ?? t("projects.page.untitledRun"),
            agent.provider,
            t(journalEntryStatusKey(agent.status)),
          ]
            .filter((part) => part !== null && part !== "")
            .join(" · ")}
        </Text>
      ))}
    </InspectionList>
  );
}

/** The skills of the Inspection tab; exported so that a test can draw that list of the tab alone. */
export function InspectionSkills({
  view,
}: {
  view: InspectionListView<ProjectInspection["skills"][number]>;
}): ReactElement {
  return (
    <InspectionList
      titleKey="projects.page.inspection.skills"
      emptyKey="projects.page.inspection.emptyList"
      view={view}
    >
      {view.shown.map((skill) => (
        <View key={skill.path} style={styles.skillRow}>
          <Text style={styles.listRowText}>{skill.name}</Text>
          {skill.description !== null ? <SkillDescription description={skill.description} /> : null}
        </View>
      ))}
    </InspectionList>
  );
}

function InspectionFrameworks({ view }: { view: InspectionListView<string> }): ReactElement {
  return (
    <InspectionList
      titleKey="projects.page.inspection.frameworks"
      emptyKey="projects.page.inspection.emptyList"
      view={view}
    >
      {view.shown.map((framework) => (
        <Text key={framework} style={styles.listRowText}>
          {framework}
        </Text>
      ))}
    </InspectionList>
  );
}

function InspectionList<Item>({
  titleKey,
  emptyKey,
  view,
  children,
}: {
  titleKey: string;
  emptyKey: string;
  view: InspectionListView<Item>;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t(titleKey)}</Text>
      {view.shown.length === 0 ? (
        <Text style={styles.mutedLine}>{t(emptyKey)}</Text>
      ) : (
        <View style={styles.listRows}>{children}</View>
      )}
      {view.moreCount > 0 ? (
        <Text style={styles.mutedLine}>
          {t("projects.page.inspection.more", { count: view.moreCount })}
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
    paddingTop: theme.spacing[3],
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  title: {
    fontSize: theme.fontSize.lg,
    color: theme.colors.foreground,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  tabBody: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
    gap: theme.spacing[3],
    paddingBottom: theme.spacing[6],
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  card: {
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[1.5],
  },
  sectionTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  mutedLine: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  journal: {
    gap: theme.spacing[3],
  },
  journalSection: {
    gap: theme.spacing[1.5],
  },
  journalRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
  },
  journalRowMain: {
    flex: 1,
    gap: theme.spacing[0.5],
  },
  inspection: {
    gap: theme.spacing[3],
  },
  summaryPath: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  listRows: {
    gap: theme.spacing[1],
  },
  listRowText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  skillRow: {
    gap: theme.spacing[0.5],
  },
}));
