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
import type { RoutineOutcome } from "@getpaseo/protocol/routines/types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useHostQueries } from "@/data/host-query";
import { isHeartbeatSchedule, resolveScheduleTitle } from "@/utils/schedule-format";
import { buildRoutinePageRoute } from "@/utils/host-routes";
import { type RoutineChipView } from "@/screens/routines/routine-chips";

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

/** One overview read per host that has rows, so every chip shares the same answer. */
function useRoutineChipsByServer(
  rows: readonly ScheduleRowView[],
): ReadonlyMap<string, RoutineChipView> {
  const byServer = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of rows) {
      const ids = map.get(row.schedule.serverId) ?? [];
      ids.push(row.schedule.id);
      map.set(row.schedule.serverId, ids);
    }
    return map;
  }, [rows]);
  const serverIds = useMemo(() => [...byServer.keys()], [byServer]);
  const merged = new Map<string, RoutineChipView>();
  const queries = useRoutineChipsForServers(
    serverIds.map((serverId) => ({ serverId, scheduleIds: byServer.get(serverId) ?? [] })),
  );
  for (const answer of queries) {
    if (answer !== undefined) {
      for (const [scheduleId, chip] of answer) {
        merged.set(scheduleId, chip);
      }
    }
  }
  return merged;
}

function useRoutineChipsForServers(
  servers: readonly { serverId: string; scheduleIds: readonly string[] }[],
): (ReadonlyMap<string, RoutineChipView> | undefined)[] {
  // One hook call for the whole list: useQueries keys by server, and a host that does not carry
  // `projectManagement` simply answers nothing for its rows.
  return useRoutineChipsList(servers);
}

function useRoutineChipsList(
  servers: readonly { serverId: string; scheduleIds: readonly string[] }[],
): (ReadonlyMap<string, RoutineChipView> | undefined)[] {
  // Implemented with one `useRoutineChips` per host through useQueries at the call site of the
  // screen would break the rules of hooks; instead one query per host reads the overview.
  const queries = useHostQueries(
    useMemo(
      () =>
        servers.map(({ serverId }) => ({
          serverId,
          queryKey: ["projects", "overview", serverId],
          dataShape: "value" as const,
          staleTimeMs: 30_000,
          enabled: true,
          read: async (client: DaemonClient) => {
            const payload = await client.getProjectOverview();
            if (payload.error !== null) throw new Error("projects.overview refused");
            return payload.projects;
          },
        })),
      [servers],
    ),
  );
  return useMemo(
    () =>
      queries.map((query, index) => {
        const projects = query.data;
        if (projects === undefined) return undefined;
        const chips = new Map<string, RoutineChipView>();
        for (const project of projects) {
          for (const report of project.routineReports) {
            if (report.outcome !== null) {
              chips.set(report.scheduleId, {
                outcome: report.outcome,
                tone: chipToneOfReport(report.outcome),
              });
            }
          }
        }
        void servers[index];
        return chips;
      }),
    [queries, servers],
  );
}

function chipToneOfReport(state: RoutineOutcome): "success" | "error" | "warning" | "muted" {
  switch (state) {
    case "done":
    case "unchanged":
      return "success";
    case "failed":
    case "missed":
      return "error";
    case "running":
    case "waiting":
    case "pending":
      return "warning";
    default:
      return "muted";
  }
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
      onOpenPage={openPage}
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
