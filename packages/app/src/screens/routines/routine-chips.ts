import type { RoutineOutcome } from "@getpaseo/protocol/routines/types";
import { useHostQueries } from "@/data/host-query";
import { type RoutineChipTone } from "@/routines/routine-page-model";
import { useHostFeature } from "@/runtime/host-features";
import { useMemo } from "react";

/**
 * The last outcome of a routine, for the chip of a row. The chip reads the overview the host
 * already answers (`ProjectRoutineReport.outcome`), never the whole page: the overview is asked
 * once per host, and each row matches its schedule id against the reports.
 */

const CHIP_STALE_MS = 30_000;

export interface RoutineChipView {
  outcome: RoutineOutcome;
  tone: RoutineChipTone;
}

function chipToneOf(state: RoutineOutcome): RoutineChipTone {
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

/** The outcomes of every routine of one host, keyed by schedule id, from the overview. */
export function useRoutineChips(
  serverId: string,
  scheduleIds: readonly string[],
): ReadonlyMap<string, RoutineChipView> {
  const enabled = useHostFeature(serverId, "projectManagement");
  const queries = useHostQueries([
    {
      serverId,
      queryKey: ["projects", "overview", serverId],
      dataShape: "value",
      staleTimeMs: CHIP_STALE_MS,
      enabled,
      read: async (client) => {
        const payload = await client.getProjectOverview();
        if (payload.error !== null) throw new Error("projects.overview refused");
        return payload.projects;
      },
    },
  ]);
  const answer = queries[0]?.data;
  const idsKey = scheduleIds.join("|");
  return useMemo(() => {
    const chips = new Map<string, RoutineChipView>();
    if (answer === undefined) return chips;
    for (const project of answer) {
      for (const report of project.routineReports) {
        if (report.outcome !== null) {
          chips.set(report.scheduleId, {
            outcome: report.outcome,
            tone: chipToneOf(report.outcome),
          });
        }
      }
    }
    // The ids only shape which rows ask; the map carries every routine of the host.
    void idsKey;
    return chips;
  }, [answer, idsKey]);
}
