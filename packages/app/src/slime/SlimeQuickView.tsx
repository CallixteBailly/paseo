import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import { useStore } from "zustand";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { PressHighlight } from "@/components/ui/press-highlight";
import { dictationStore, type DictationTarget } from "@/dictation";
import { useHosts } from "@/runtime/host-runtime";
import { useDraftStore } from "@/stores/draft-store";
import { NEW_WORKSPACE_DRAFT_KEY } from "@/stores/draft-keys";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { buildNewWorkspaceRoute, buildSchedulesRoute } from "@/utils/host-routes";
import { formatNextRun } from "@/utils/schedule-format";
import type { SlimeRoutineItem } from "@getpaseo/protocol/slime/types";
import {
  quickViewConversationCount,
  quickViewConversations,
  quickViewTasks,
  type SlimeConversationRow,
} from "./quick-view-model";
import type { SlimeAgentInput } from "./derive-slime-state";

/**
 * The quick view of the Slime (spec 4.5): the conversations that need attention and the automatic
 * tasks, two counted groups, and a composer that hands a new order to the New workspace flow with
 * the dictated or typed text. It closes when the main window opens a page.
 */

// The page of a routine is a route another plan adds; until it exists the Report action stays
// hidden behind this constant, and a task opens the Schedules screen alone.
export const ROUTINE_PAGE_ROUTE_AVAILABLE = false;

export interface SlimeQuickViewProps {
  /** The agents of every server, as the session store holds them. */
  agents: readonly (SlimeAgentInput & { serverId: string })[];
  /** The schedules of every server. */
  routines: readonly SlimeRoutineItem[];
  /** The moment the rows are computed at, as an ISO string. */
  now?: string;
  onClose: () => void;
}

const STATUS_KEYS: Record<SlimeConversationRow["group"], string> = {
  permission: "slime.status.waiting_approval",
  running: "slime.status.running",
  waiting: "slime.status.waiting",
  failed: "slime.status.error",
};

export function SlimeQuickView({ agents, routines, now, onClose }: SlimeQuickViewProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const conversations = quickViewConversations(agents, now ?? new Date().toISOString());
  const conversationTotal = quickViewConversationCount(agents, now ?? new Date().toISOString());
  const tasks = quickViewTasks(routines);

  const openAgent = useCallback(
    (row: SlimeConversationRow) => {
      onClose();
      navigateToAgent({ serverId: row.serverId, agentId: row.agentId });
    },
    [onClose],
  );

  const openSchedules = useCallback(() => {
    onClose();
    router.push(buildSchedulesRoute());
  }, [onClose, router]);

  return (
    <View testID="slime-quick-view" style={styles.panel}>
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
      <OrderComposer onSubmit={onClose} />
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

/** One automatic task of the quick view. The Report action waits for the routine page route. */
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
        {ROUTINE_PAGE_ROUTE_AVAILABLE ? (
          <Button variant="ghost" size="sm" onPress={onOpen} accessibilityLabel={reportLabel}>
            {reportLabel}
          </Button>
        ) : null}
      </View>
      <Text style={styles.rowHint}>{hint}</Text>
    </PressHighlight>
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

/** The composer of a new order: typed, or dictated. Submitting hands the order to the New workspace flow. */
function OrderComposer({ onSubmit }: { onSubmit: () => void }) {
  const { t } = useTranslation();
  const router = useRouter();
  const hosts = useHosts();
  const serverId = hosts[0]?.serverId;
  const [text, setText] = useState("");
  const [resetKey, setResetKey] = useState(0);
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

  const submit = useCallback(() => {
    const order = text.trim();
    if (order === "") return;
    // The New workspace flow owns the creation: the order is staged in its draft, so the screen
    // opens with the composer filled and the owner confirms the start.
    useDraftStore.getState().stageDraftText({ draftKey: NEW_WORKSPACE_DRAFT_KEY, text: order });
    setText("");
    setResetKey((key) => key + 1);
    onSubmit();
    router.push(buildNewWorkspaceRoute());
  }, [onSubmit, router, text]);

  return (
    <View style={composerStyles.composer}>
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
  );
}

const composerStyles = StyleSheet.create((theme) => ({
  composer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flex: 1,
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
  taskLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
}));
