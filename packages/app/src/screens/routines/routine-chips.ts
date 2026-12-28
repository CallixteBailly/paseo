import type { RoutineOutcome } from "@getpaseo/protocol/routines/types";
import { useHostQuery } from "@/data/host-query";
import { type RoutineChipTone } from "@/routines/routine-page-model";
import { useHostFeature } from "@/runtime/host-features";

/**
 * The last outcome of a routine, read from its page for the chip of a row. The list of schedules
 * carries no run fields, so the chip reads the page the routine keeps, once per row, gated on the
 * `routines` feature of the host and kept while the host is away.
 */

const CHIP_STALE_MS = 60_000;

export interface RoutineChipView {
  outcome: RoutineOutcome;
  tone: RoutineChipTone;
}

export function useRoutineChip(serverId: string, scheduleId: string): RoutineChipView | null {
  const enabled = useHostFeature(serverId, "routines");
  const query = useHostQuery({
    serverId,
    queryKey: ["routines", "chip", serverId, scheduleId],
    dataShape: "value",
    staleTimeMs: CHIP_STALE_MS,
    enabled,
    // The `client.routines.*` wrapper sits on `createPaseoClient`, which the app does not hold:
    // the chip sends the same wire request through the raw method of the DaemonClient.
    read: async (client) => {
      const payload = await client.getRoutinePage(scheduleId);
      if (payload.refused !== null || payload.error !== null || payload.page === null) {
        return null;
      }
      return payload.page;
    },
  });
  const page = query.data;
  if (page === undefined || page === null) {
    return null;
  }
  return { outcome: page.state, tone: chipToneOf(page.state) };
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
