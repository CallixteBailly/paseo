import {
  ProjectInspectionAgentSchema,
  ProjectInspectionWorkspaceSchema,
  type ProjectInspection,
} from "@getpaseo/protocol/projects/types";
import type { z } from "zod";
import { journalEntryOf, type JournalAgent } from "./project-journal.js";

/**
 * The inspection of a project: its summary, its workspaces, its agents and the skills of its
 * folder, each capped. Pure: the caller resolves the records and reads the folder.
 */

/** Workspaces and agents an inspection holds, at the most each. */
export const PROJECT_INSPECTION_MAX = 50;

export interface ProjectInspectionInput {
  projectId: string;
  rootPath: string;
  displayName: string;
  kind: "git" | "non_git";
  createdAt: string;
  updatedAt: string;
  folderExists: boolean;
  /** The workspaces of the project, archived included. */
  workspaces: ReadonlyArray<{
    workspaceId: string;
    displayName: string;
    cwd: string;
    branch?: string | null;
    archivedAt?: string | null;
  }>;
  /** The agents of its workspaces, archived included. */
  agents: readonly JournalAgent[];
  skills: ProjectInspection["skills"];
  frameworks: readonly string[];
}

/**
 * The inspection with fifty workspaces and fifty agents at the most, archived included, and
 * `truncated` when a cap cut a list.
 */
export function buildInspection(input: ProjectInspectionInput): ProjectInspection {
  type ProjectInspectionWorkspace = z.infer<typeof ProjectInspectionWorkspaceSchema>;
  type ProjectInspectionAgent = z.infer<typeof ProjectInspectionAgentSchema>;
  const workspaces: ProjectInspectionWorkspace[] = input.workspaces
    .slice(0, PROJECT_INSPECTION_MAX)
    .map((workspace) => ({
      workspaceId: workspace.workspaceId,
      displayName: workspace.displayName,
      cwd: workspace.cwd,
      branch: workspace.branch ?? null,
      archived: Boolean(workspace.archivedAt),
    }));
  const now = new Date().toISOString();
  const agents: ProjectInspectionAgent[] = input.agents
    .slice(0, PROJECT_INSPECTION_MAX)
    .map((agent) =>
      Object.assign(journalEntryOf(agent, "done", new Map(), now), {
        archived: Boolean(agent.archivedAt),
      }),
    );
  return {
    projectId: input.projectId,
    rootPath: input.rootPath,
    displayName: input.displayName,
    kind: input.kind,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    folderExists: input.folderExists,
    workspaces,
    agents,
    skills: input.skills,
    frameworks: [...input.frameworks],
    truncated:
      input.workspaces.length > PROJECT_INSPECTION_MAX ||
      input.agents.length > PROJECT_INSPECTION_MAX,
  };
}
