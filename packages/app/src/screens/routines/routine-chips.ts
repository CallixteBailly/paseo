import type { ProjectListItem } from "@getpaseo/protocol/projects/types";
import type { RoutineOutcome } from "@getpaseo/protocol/routines/types";
import type { RoutineChipTone } from "@/routines/routine-page-model";

/**
 * The chip of a routine on a row: the outcome the overview already answers
 * (`ProjectRoutineReport.outcome`), never the whole page. The overview is asked once per host,
 * under the key and the shape of the screen of the projects, and each row matches its schedule id
 * against the reports.
 */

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

/**
 * The chip of every routine that has an outcome, keyed by schedule id, read from the items of
 * the overview.
 */
export function routineChipsOf(
  projects: readonly ProjectListItem[] | undefined,
): ReadonlyMap<string, RoutineChipView> {
  const chips = new Map<string, RoutineChipView>();
  if (projects === undefined) return chips;
  for (const project of projects) {
    for (const report of project.routineReports) {
      if (report.outcome !== null) {
        chips.set(report.scheduleId, {
          outcome: report.outcome,
          tone: chipToneOf(report.outcome),
        });
      }
    }
  }
  return chips;
}
