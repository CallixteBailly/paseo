import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter, type Href } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import { useStore } from "zustand";
import type { SlimeRoutineItem } from "@getpaseo/protocol/slime/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useMenuTrigger } from "@/components/ui/menu";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { getDesktopHost } from "@/desktop/host";
import { useHostQuery } from "@/data/host-query";
import { dictationStore, type DictationTarget } from "@/dictation";
import { useHostFeature } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { useDraftStore } from "@/stores/draft-store";
import { NEW_WORKSPACE_DRAFT_KEY, buildDraftStoreKey, generateDraftId } from "@/stores/draft-keys";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import {
  buildHostAgentDetailRoute,
  buildHostWorkspaceOpenRoute,
  buildNewWorkspaceRoute,
  buildSchedulesRoute,
} from "@/utils/host-routes";
import { formatNextRun } from "@/utils/schedule-format";
import {
  quickViewConversationCount,
  quickViewConversations,
  quickViewOrderTarget,
  quickViewTasks,
  quickViewWorkspaceInputs,
  type QuickViewProjectChoice,
  type QuickViewWorkspaceInput,
  type SlimeConversationRow,
} from "./quick-view-model";
import type { SlimeAgentInput } from "./derive-slime-state";

/**
 * The quick view of the Slime (spec 4.5): the conversations that need attention and the automatic
 * tasks, two counted groups, and a composer that hands a new order to the New workspace flow with
 * the dictated or typed text. It closes when the main window opens a page. On the surface of the
 * floating window, a command that opens something opens it in a main window and the floating
 * window stays on its surface.
 */

// The page of a routine exists: the Report action opens it, and a task opens it with its page.
export const ROUTINE_PAGE_ROUTE_AVAILABLE = true;

export interface SlimeQuickViewProps {
  /** The agents of every server, as the session store holds them. */
  agents: readonly (SlimeAgentInput & { serverId: string })[];
  /** The schedules of every server. */
  routines: readonly SlimeRoutineItem[];
  /** The moment the rows are computed at, as an ISO string. */
  now?: string;
  /** The surface of the floating window: its commands open in a main window, not in this one. */
  surface?: boolean;
  onClose: () => void;
}

const STATUS_KEYS: Record<SlimeConversationRow["group"], string> = {
  permission: "slime.status.waiting_approval",
  running: "slime.status.running",
  waiting: "slime.status.waiting",
  failed: "slime.status.error",
};

/**
 * Opens a route of the app. On the surface of the floating window, through the bridge only: a main
 * window (the one the owner works in) navigates itself, and the floating window never leaves its
 * surface, not even when the bridge refuses the route or fails: a route the main process refused
 * is not handed to the router, which would read `//host` as an address outside the app, and the
 * surface has no way back once navigated. Outside the desktop the quick view keeps the router of
 * its own window, as does an older shell (COMPAT(slimeWindow)) in a window that is not the surface.
 */
function useQuickViewRouteOpener(surface: boolean): (route: string) => void {
  const router = useRouter();
  return useCallback(
    (route: string) => {
      if (surface) {
        const navigateMainWindow = getDesktopHost()?.slime?.navigateMainWindow;
        if (typeof navigateMainWindow === "function") {
          void navigateMainWindow(route).catch(() => undefined);
        }
        return;
      }
      router.push(route as Href);
    },
    [router, surface],
  );
}

/**
 * The route that opens an agent in a window that did not compute it: the workspace route with
 * the agent as its open intent when the session store knows the workspace of the agent, the
 * deep link route otherwise, and the window that takes the route resolves the agent on its own.
 */
function agentRouteOf(row: SlimeConversationRow): string {
  const session = useSessionStore.getState().sessions[row.serverId];
  const agent = session?.agents.get(row.agentId) ?? session?.agentDetails.get(row.agentId);
  return buildHostAgentDetailRoute(row.serverId, row.agentId, agent?.workspaceId);
}

export function SlimeQuickView({
  agents,
  routines,
  now,
  surface = false,
  onClose,
}: SlimeQuickViewProps) {
  const { t } = useTranslation();
  const openRoute = useQuickViewRouteOpener(surface);
  const conversations = quickViewConversations(agents, now ?? new Date().toISOString());
  const conversationTotal = quickViewConversationCount(agents, now ?? new Date().toISOString());
  const tasks = quickViewTasks(routines);

  const openAgent = useCallback(
    (row: SlimeConversationRow) => {
      onClose();
      if (surface) {
        openRoute(agentRouteOf(row));
        return;
      }
      navigateToAgent({ serverId: row.serverId, agentId: row.agentId });
    },
    [onClose, openRoute, surface],
  );

  const openSchedules = useCallback(() => {
    onClose();
    openRoute(buildSchedulesRoute());
  }, [onClose, openRoute]);

  // On the surface of the floating window the panel is bounded by its window: its two lists
  // scroll there, so the composer stays within reach whatever they hold.
  const groups = (
    <>
      <View style={styles.group}>
        <Text style={styles.groupTitle}>
          {t("slime.quickView.conversations")}
          {conversationTotal > 0 ? ` (${conversationTotal})` : ""}
        </Text>
        {conversations.length === 0 ? (
          <Text style={styles.empty}>{t("slime.quickView.emptyConversations")}</Text>
        ) : (
          conversations.map((row) => (
            <ConversationRow
              key={`${row.serverId}:${row.agentId}`}
              row={row}
              openLabel={t("slime.quickView.untitledConversation")}
              statusLabel={t(STATUS_KEYS[row.group])}
              onOpen={openAgent}
            />
          ))
        )}
      </View>
      <View style={styles.group}>
        <Text style={styles.groupTitle}>{t("slime.quickView.tasks")}</Text>
        {tasks.length === 0 ? (
          <Text style={styles.empty}>{t("slime.quickView.emptyTasks")}</Text>
        ) : (
          tasks.map((task) => (
            <TaskRow
              key={task.scheduleId}
              title={task.title === "" ? t("slime.quickView.untitledTask") : task.title}
              hint={taskLineHint(task, t)}
              reportLabel={t("slime.quickView.report")}
              onOpen={openSchedules}
            />
          ))
        )}
      </View>
    </>
  );

  return (
    <View testID="slime-quick-view" style={[styles.panel, surface ? styles.panelSurface : null]}>
      {surface ? <ScrollView style={styles.groups}>{groups}</ScrollView> : groups}
      <OrderComposer onSubmit={onClose} openRoute={openRoute} surface={surface} />
    </View>
  );
}

/** One conversation of the quick view. */
function ConversationRow({
  row,
  openLabel,
  statusLabel,
  onOpen,
}: {
  row: SlimeConversationRow;
  openLabel: string;
  statusLabel: string;
  onOpen: (row: SlimeConversationRow) => void;
}) {
  const open = useCallback(() => onOpen(row), [onOpen, row]);
  return (
    <PressHighlight onPress={open} style={styles.row} accessibilityRole="button">
      <Text numberOfLines={1} style={styles.rowTitle}>
        {row.title === null ? openLabel : row.title}
      </Text>
      <Text style={styles.rowHint}>{statusLabel}</Text>
    </PressHighlight>
  );
}

/**
 * One automatic task of the quick view. The row is its one pressable and opens the schedules,
 * where the page of the routine stands; the word at the end of its first line says so, as a text
 * and not a second button.
 */
function TaskRow({
  title,
  hint,
  reportLabel,
  onOpen,
}: {
  title: string;
  hint: string;
  reportLabel: string;
  onOpen: () => void;
}) {
  return (
    <PressHighlight onPress={onOpen} style={styles.row} accessibilityRole="button">
      <View style={styles.taskLine}>
        <Text numberOfLines={1} style={styles.rowTitle}>
          {title}
        </Text>
        {ROUTINE_PAGE_ROUTE_AVAILABLE ? <Text style={styles.rowAction}>{reportLabel}</Text> : null}
      </View>
      <Text style={styles.rowHint}>{hint}</Text>
    </PressHighlight>
  );
}

/**
 * The picker of the project of a new order: a button that is itself the trigger of its menu, as
 * the pill of a plugin is, so that no button sits inside another.
 */
export function ProjectPickerButton({ label }: { label: string }): ReactElement {
  const { t } = useTranslation();
  const ref = useRef<View>(null);
  const trigger = useMenuTrigger({ ref });
  const accessibilityState = useMemo(() => ({ expanded: trigger.open }), [trigger.open]);
  return (
    <Button
      {...trigger.webProps}
      ref={trigger.ref}
      variant="outline"
      size="sm"
      style={composerStyles.projectPicker}
      accessibilityLabel={t("slime.quickView.projectPicker.label")}
      accessibilityState={accessibilityState}
      onPress={trigger.onPress}
      testID="slime-quick-view-project-picker"
    >
      {label}
    </Button>
  );
}

function taskLineHint(
  task: { nextRunAt: string | null; outcome: SlimeRoutineItem["outcome"] },
  t: (key: string) => string,
): string {
  if (task.nextRunAt !== null) return formatNextRun(task.nextRunAt);
  if (task.outcome === null) return "";
  return t(`slime.outcome.${task.outcome}`);
}

/** The draft key of the quick view composer, which its dictation shares. */
export const SLIME_COMPOSER_DRAFT_KEY = "slime-quick-view";

/** The projects of the server, as the picker of the composer reads them. */
interface QuickViewProjectOption extends QuickViewProjectChoice {
  displayName: string;
}

const EMPTY_PROJECTS: readonly QuickViewProjectOption[] = [];

/**
 * The workspaces of one server, as the order target reads them. Read at submit, not in render.
 * The session directory holds the active workspaces only: an archived one leaves it on archive.
 * The model still keeps an `archived` flag, so a directory that carries archived rows one day
 * cannot hand the order to one of them.
 */
function workspacesOfServer(serverId: string): QuickViewWorkspaceInput[] {
  const workspaces = useSessionStore.getState().sessions[serverId]?.workspaces;
  return quickViewWorkspaceInputs(Array.from(workspaces?.values() ?? []));
}

/** The composer of a new order: typed, or dictated, with the project the order starts in. */
function OrderComposer({
  onSubmit,
  openRoute,
  surface,
}: {
  onSubmit: () => void;
  openRoute: (route: string) => void;
  surface: boolean;
}) {
  const { t } = useTranslation();
  const hosts = useHosts();
  const serverId = hosts[0]?.serverId;
  const supportsProjects = useHostFeature(serverId, "projectManagement");
  const [text, setText] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [project, setProject] = useState<QuickViewProjectOption | null>(null);
  const isDictating = useStore(
    dictationStore,
    (state) => state.sessionsByTargetKey[SLIME_COMPOSER_DRAFT_KEY]?.status.kind === "recording",
  );

  const target = useMemo<DictationTarget | null>(
    () =>
      serverId === undefined
        ? null
        : { key: SLIME_COMPOSER_DRAFT_KEY, sendsTo: SLIME_COMPOSER_DRAFT_KEY, open: null },
    [serverId],
  );
  const receiveTranscript = useCallback((incoming: string) => {
    setText((current) => (current === "" ? incoming : `${current} ${incoming}`));
  }, []);
  // The panel owns its target's transcript while it is open: the composer of the Slime takes it
  // even though no pane of the main window is focused behind it.
  useEffect(() => {
    if (target === undefined || target === null) return undefined;
    return dictationStore.attachComposer(target, { isOnScreen: true, receiveTranscript });
  }, [target, receiveTranscript]);

  const startDictation = useCallback(() => {
    if (target === null || serverId === undefined) return;
    void dictationStore.start({ target, serverId, muteOutput: true });
  }, [serverId, target]);

  // The projects of the server, in the order the server ranks them. Asked only of a host that
  // carries the projects feature: another refuses the read, and the composer keeps the flow it
  // had before.
  const projectsQuery = useHostQuery({
    serverId,
    queryKey: ["slime", "quick-view-projects", serverId ?? ""],
    dataShape: "value",
    staleTimeMs: 30_000,
    refetchOnMount: "always",
    enabled: serverId !== undefined && supportsProjects,
    read: async (client) => {
      // The `client.projects.*` wrapper sits on `createPaseoClient`, which the app does not
      // hold: the composer sends the same wire request through the raw method of the DaemonClient.
      const payload = await client.getProjectOverview();
      if (payload.error !== null) throw new Error(payload.error);
      return payload.projects.map((item) => ({
        projectId: item.projectId,
        rootPath: item.rootPath,
        displayName: item.displayName,
      }));
    },
  });
  const projects = projectsQuery.data ?? EMPTY_PROJECTS;

  const submit = useCallback(() => {
    const order = text.trim();
    if (order === "") return;
    setText("");
    setResetKey((key) => key + 1);
    // Without a host there is no project to choose: the order falls to the flow it always took.
    if (serverId === undefined) {
      useDraftStore.getState().stageDraftText({ draftKey: NEW_WORKSPACE_DRAFT_KEY, text: order });
      onSubmit();
      openRoute(buildNewWorkspaceRoute());
      return;
    }
    const orderTarget = quickViewOrderTarget({ project, workspaces: workspacesOfServer(serverId) });
    if (orderTarget.kind === "workspace") {
      // The order lands in a draft tab of the workspace: its composer shows the text, and the
      // owner confirms the start there. The draft key names the tab, not an agent.
      const draftId = generateDraftId();
      useDraftStore.getState().stageDraftText({
        draftKey: buildDraftStoreKey({ serverId, agentId: "", draftId }),
        text: order,
      });
      onSubmit();
      if (surface) {
        // The staged draft reaches the other windows through their storage, and the open intent
        // of the route opens the draft tab in the main window that takes it.
        openRoute(
          buildHostWorkspaceOpenRoute(serverId, orderTarget.workspaceId, `draft:${draftId}`),
        );
        return;
      }
      navigateToWorkspace({
        serverId,
        workspaceId: orderTarget.workspaceId,
        target: { kind: "draft", draftId },
      });
      return;
    }
    // The New workspace flow owns the creation: the order is staged in its draft, so the screen
    // opens with the composer filled and the owner confirms the start.
    useDraftStore.getState().stageDraftText({ draftKey: NEW_WORKSPACE_DRAFT_KEY, text: order });
    onSubmit();
    openRoute(
      orderTarget.kind === "new-workspace-for-project"
        ? buildNewWorkspaceRoute({
            serverId,
            projectId: orderTarget.projectId,
            sourceDirectory: orderTarget.sourceDirectory,
          })
        : buildNewWorkspaceRoute(),
    );
  }, [onSubmit, openRoute, project, serverId, surface, text]);

  const projectLabel = project?.displayName ?? t("slime.quickView.projectPicker.none");

  const clearProject = useCallback(() => setProject(null), []);

  return (
    <View style={composerStyles.composer}>
      {projects.length > 0 ? (
        <DropdownMenu>
          <ProjectPickerButton label={projectLabel} />
          <DropdownMenuContent width={220} testID="slime-quick-view-project-menu">
            <DropdownMenuItem
              testID="slime-quick-view-project-none"
              selected={project === null}
              onSelect={clearProject}
            >
              {t("slime.quickView.projectPicker.none")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {projects.map((option) => (
              <QuickViewProjectOptionRow
                key={option.projectId}
                option={option}
                selected={project?.projectId === option.projectId}
                onPick={setProject}
              />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <View style={composerStyles.composerRow}>
        <FormTextInput
          initialValue={text}
          onChangeText={setText}
          onSubmitEditing={submit}
          resetKey={resetKey}
          placeholder={t("slime.quickView.composerPlaceholder")}
          returnKeyType="send"
          blurOnSubmit={false}
        />
        {target !== null ? (
          <Button variant="outline" size="sm" onPress={startDictation}>
            {isDictating ? t("slime.quickView.dictating") : t("slime.quickView.dictate")}
          </Button>
        ) : null}
      </View>
    </View>
  );
}

function QuickViewProjectOptionRow({
  option,
  selected,
  onPick,
}: {
  option: QuickViewProjectOption;
  selected: boolean;
  onPick: (option: QuickViewProjectOption) => void;
}): ReactElement {
  const pick = useCallback(() => onPick(option), [onPick, option]);
  return (
    <DropdownMenuItem
      testID={`slime-quick-view-project-${option.projectId}`}
      selected={selected}
      onSelect={pick}
    >
      {option.displayName}
    </DropdownMenuItem>
  );
}

const composerStyles = StyleSheet.create((theme) => ({
  // Never a `flex: 1` here: its basis of zero resolves to zero under a panel whose height is
  // defined, as it is on the surface of the floating window, and the free space is then shared
  // with the lists, which grow while the composer overflows its own box. Sized by its content,
  // and never shrunk: the lists scroll instead.
  composer: {
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  composerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  projectPicker: {
    alignSelf: "flex-start",
  },
}));

const styles = StyleSheet.create((theme) => ({
  panel: {
    width: 320,
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: theme.borderWidth[1],
    borderRadius: theme.borderRadius.xl,
    padding: theme.spacing[3],
    gap: theme.spacing[3],
  },
  /** The drawer of the companion: the width of its window less the padding of the surface, its
   * height bounded by the frame; the lists shrink, the composer stays. */
  panelSurface: {
    width: "100%",
    maxWidth: "100%",
    maxHeight: "100%",
    flexShrink: 1,
  },
  groups: {
    flexShrink: 1,
  },
  group: {
    gap: theme.spacing[1],
  },
  groupTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  empty: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundExtraMuted,
  },
  row: {
    borderRadius: theme.borderRadius.base,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    gap: theme.spacing[0.5],
  },
  rowTitle: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  rowHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  rowAction: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.primary,
  },
  taskLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
}));
