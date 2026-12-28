import type { ProjectInspection } from "@getpaseo/protocol/projects/types";

type ProjectInspectionWorkspace = ProjectInspection["workspaces"][number];
type ProjectInspectionAgent = ProjectInspection["agents"][number];
type ProjectInspectionSkill = ProjectInspection["skills"][number];
import { projectDisplayPath } from "./projects-overview-model";

/**
 * The inspection of a project, pure so a test reads it: the summary of the folder and each list
 * capped, with the count of what the cap hid, so every list says how many are missing.
 */

/** How many rows a list of the inspection shows before its "and N more" line. */
export const INSPECTION_LIST_MAX = 10;

export interface InspectionListView<Item> {
  shown: readonly Item[];
  /** How many the display cap hid. Zero when the list fits. */
  moreCount: number;
}

export interface ProjectInspectionView {
  displayName: string;
  /** The folder relative to the home of the host, as the tab shows it. */
  displayPath: string;
  kind: ProjectInspection["kind"];
  createdAt: string;
  updatedAt: string;
  /** False when the folder of the project is gone: the tab says so instead of the lists. */
  folderExists: boolean;
  workspaces: InspectionListView<ProjectInspectionWorkspace>;
  agents: InspectionListView<ProjectInspectionAgent>;
  skills: InspectionListView<ProjectInspectionSkill>;
  frameworks: InspectionListView<string>;
  /** True when the daemon said its answer was cut before the display cap of the tab. */
  truncated: boolean;
}

function cappedList<Item>(items: readonly Item[]): InspectionListView<Item> {
  return {
    shown: items.slice(0, INSPECTION_LIST_MAX),
    moreCount: Math.max(0, items.length - INSPECTION_LIST_MAX),
  };
}

/** The inspection as the tab draws it: the summary, and each list capped with its missing count. */
export function projectInspectionView(inspection: ProjectInspection): ProjectInspectionView {
  return {
    displayName: inspection.displayName,
    displayPath: projectDisplayPath(inspection.rootPath),
    kind: inspection.kind,
    createdAt: inspection.createdAt,
    updatedAt: inspection.updatedAt,
    folderExists: inspection.folderExists,
    workspaces: cappedList(inspection.workspaces),
    agents: cappedList(inspection.agents),
    skills: cappedList(inspection.skills),
    frameworks: cappedList(inspection.frameworks),
    truncated: inspection.truncated,
  };
}
