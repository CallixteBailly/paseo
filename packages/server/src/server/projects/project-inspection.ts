import {
  ProjectInspectionAgentSchema,
  ProjectInspectionWorkspaceSchema,
  type ProjectInspection,
} from "@getpaseo/protocol/projects/types";
import type { z } from "zod";
import { journalEntryOf, statusOfAgent, type JournalAgent } from "./project-journal.js";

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
  /** The moment the agent statuses are read against, in ISO. */
  now: string;
  folderExists: boolean;
  /** The workspaces of the project, archived included. */
  workspaces: ReadonlyArray<{
    workspaceId: string;
    displayName: string;
    cwd: string;
    branch?: string | null;
    archivedAt?: string | null;
  }>;
  /** The agents of its workspaces, archived included, at the cap at the most. */
  agents: readonly JournalAgent[];
  skills: ProjectInspection["skills"];
  frameworks: readonly string[];
  /** True when a cap cut the lists the caller read; derived from the lengths when absent. */
  truncated?: boolean;
}

/**
 * The inspection with fifty workspaces and fifty agents at the most, archived included, each
 * classified as the journal reads it, and `truncated` when a cap cut a list.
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
  const agents: ProjectInspectionAgent[] = input.agents
    .slice(0, PROJECT_INSPECTION_MAX)
    .map((agent) =>
      Object.assign(journalEntryOf(agent, statusOfAgent(agent), new Map(), input.now), {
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
      input.truncated ??
      (input.workspaces.length > PROJECT_INSPECTION_MAX ||
        input.agents.length > PROJECT_INSPECTION_MAX),
  };
}
