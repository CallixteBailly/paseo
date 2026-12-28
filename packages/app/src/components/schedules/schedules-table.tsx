import { router } from "expo-router";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ScheduleRow, type ScheduleRowPending } from "@/components/schedules/schedule-row";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import type { AggregatedSchedule } from "@/hooks/use-schedules";
import type { ScheduleDerivedState } from "@/schedules/schedule-derivation";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { useHostQueries } from "@/data/host-query";
import { projectsOverviewQueryKey, readProjectsOverview } from "@/projects/project-overview-read";
import { useHostFeature, useHostFeatureAvailabilityMap } from "@/runtime/host-features";
import { isHeartbeatSchedule, resolveScheduleTitle } from "@/utils/schedule-format";
import { buildRoutinePageRoute } from "@/utils/host-routes";
import { routineChipsOf, type RoutineChipView } from "@/screens/routines/routine-chips";

/** A schedule plus the client-derived fields the row renders. */
export interface ScheduleRowView {
  schedule: AggregatedSchedule;
  targetLabel: string;
  provider: string | null;
  state: ScheduleDerivedState;
  serverName: string;
  /** True when only one host exists, so the host name is redundant in rows. */
  singleHost: boolean;
}

interface SchedulesTableProps {
  rows: ScheduleRowView[];
  /**
   * The form sheet is owned by the screen (it serves both create and edit and
   * shares the screen's "New schedule" button), so the table delegates edit
   * upward rather than mounting a second sheet here.
   */
  onEditSchedule: (schedule: AggregatedSchedule) => void;
}

/**
 * The schedules list: a single settings-style card of rows across every
 * connected host, in a full-width list matching the History screen. Rows own
 * their host-scoped mutations (pause/resume/run/delete via the mutations hook +
 * a destructive confirm) and delegate editing upward.
 */
export function SchedulesTable({ rows, onEditSchedule }: SchedulesTableProps): ReactElement {
  const isCompact = useIsCompactFormFactor();

  const openRoutinePage = useCallback((row: ScheduleRowView) => {
    router.push(buildRoutinePageRoute(row.schedule.serverId, row.schedule.id));
  }, []);

  // The last outcome of each routine, read from the overview the host already answers.
  const chipsByServer = useRoutineChipsByServer(rows);
  return (
    <View
      style={isCompact ? styles.listContentCompact : styles.listContentWide}
      testID="schedules-table"
    >
      <View style={settingsStyles.card}>
        {rows.map((row, index) => (
          <SchedulesTableRow
            key={`${row.schedule.serverId}:${row.schedule.id}`}
            row={row}
            isFirst={index === 0}
            onEditSchedule={onEditSchedule}
            onOpenPage={openRoutinePage}
            chip={chipsByServer.get(row.schedule.id) ?? null}
          />
        ))}
      </View>
    </View>
  );
}

/**
 * One overview read per host that has rows, so every chip shares the same answer. A host that does
 * not carry the projects feature is not asked: it would refuse the read, and its rows keep no chip.
 */
function useRoutineChipsByServer(
  rows: readonly ScheduleRowView[],
): ReadonlyMap<string, RoutineChipView> {
  const serverIds = useMemo(() => [...new Set(rows.map((row) => row.schedule.serverId))], [rows]);
  const supportsProjects = useHostFeatureAvailabilityMap(serverIds, "projectManagement");
  // One query per host, through `useQueries`: a hook per host written by hand would break the
  // rules of hooks. The key and the read are those of the page of the projects.
  const reads = useMemo(
    () =>
      serverIds.map((serverId) => ({
        serverId,
        queryKey: projectsOverviewQueryKey(serverId),
        dataShape: "value" as const,
        staleTimeMs: 30_000,
        enabled: supportsProjects.get(serverId) === true,
        read: readProjectsOverview,
      })),
    [serverIds, supportsProjects],
  );
  const queries = useHostQueries(reads);

  const merged = new Map<string, RoutineChipView>();
  for (const query of queries) {
    for (const [scheduleId, chip] of routineChipsOf(query.data?.projects)) {
      merged.set(scheduleId, chip);
    }
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Per-row wrapper owns local in-flight state and binds mutations to this
// schedule's host. Local state keeps pending precise to the acting row even
// when several rows are acted on at once (the mutations hook exposes only a
// single global pending flag per action).
// ---------------------------------------------------------------------------

const NO_PENDING: ScheduleRowPending = {};

function SchedulesTableRow({
  row,
  isFirst,
  onEditSchedule,
  onOpenPage,
  chip,
}: {
  row: ScheduleRowView;
  isFirst: boolean;
  onEditSchedule: (schedule: AggregatedSchedule) => void;
  onOpenPage: (row: ScheduleRowView) => void;
  chip: RoutineChipView | null;
}): ReactElement {
  const { t } = useTranslation();
  const openPage = useCallback(() => onOpenPage(row), [onOpenPage, row]);
  const { schedule } = row;
  const { id, serverId } = schedule;
  const mutations = useScheduleMutations({ serverId });
  // The page of a routine exists only where the host carries the routines.
  const supportsRoutines = useHostFeature(serverId, "routines");
  const [pending, setPending] = useState<ScheduleRowPending>(NO_PENDING);

  const runAction = useCallback(
    async (key: keyof ScheduleRowPending, action: () => Promise<void>): Promise<void> => {
      setPending((current) => ({ ...current, [key]: true }));
      try {
        await action();
      } catch {
        // Mutations roll back their own optimistic cache writes on error and
        // re-fetch on settle; surfacing per-row toasts here is out of scope.
      } finally {
        setPending((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
      }
    },
    [],
  );

  const handleEdit = useCallback(() => {
    onEditSchedule(schedule);
  }, [onEditSchedule, schedule]);

  const handlePause = useCallback(() => {
    void runAction("pause", () => mutations.pauseSchedule(id));
  }, [runAction, mutations, id]);

  const handleResume = useCallback(() => {
    void runAction("resume", () => mutations.resumeSchedule(id));
  }, [runAction, mutations, id]);

  const handleRunNow = useCallback(() => {
    void runAction("runNow", () => mutations.runScheduleNow(id));
  }, [runAction, mutations, id]);

  const handleDelete = useCallback(() => {
    void (async () => {
      const isHeartbeat = isHeartbeatSchedule(schedule);
      const confirmed = await confirmDialog({
        title: t(isHeartbeat ? "schedules.deleteHeartbeatTitle" : "schedules.deleteScheduleTitle"),
        message: t(
          isHeartbeat ? "schedules.deleteHeartbeatMessage" : "schedules.deleteScheduleMessage",
          { name: resolveScheduleTitle(schedule) },
        ),
        confirmLabel: t("schedules.deleteConfirm"),
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
      await runAction("delete", () => mutations.deleteSchedule(id));
    })();
  }, [runAction, mutations, id, schedule, t]);

  return (
    <ScheduleRow
      serverId={row.schedule.serverId}
      schedule={schedule}
      targetLabel={row.targetLabel}
      provider={row.provider}
      state={row.state}
      serverName={row.serverName}
      singleHost={row.singleHost}
      isFirst={isFirst}
      outcome={chip?.outcome ?? null}
      onOpenPage={supportsRoutines ? openPage : undefined}
      pending={pending}
      onEdit={handleEdit}
      onPause={handlePause}
      onResume={handleResume}
      onRunNow={handleRunNow}
      onDelete={handleDelete}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  // Full-width list padding matching the History screen.
  listContentCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  listContentWide: {
    paddingHorizontal: theme.spacing[6],
  },
}));
