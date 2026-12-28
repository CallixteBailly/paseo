import { describe, expect, it } from "vitest";
import {
  PROJECT_INSPECTION_MAX,
  buildInspection,
  type ProjectInspectionInput,
} from "./project-inspection.js";

const AT = "2026-12-28T10:00:00.000Z";

function input(over: Partial<ProjectInspectionInput> = {}): ProjectInspectionInput {
  return {
    projectId: "p1",
    rootPath: "/tmp/p1",
    displayName: "P1",
    kind: "non_git",
    createdAt: AT,
    updatedAt: AT,
    now: AT,
    folderExists: true,
    workspaces: [
      {
        workspaceId: "ws-1",
        displayName: "Main",
        cwd: "/tmp/p1",
        branch: "main",
        archivedAt: null,
      },
    ],
    agents: [
      {
        id: "agent-1",
        provider: "claude",
        workspaceId: "ws-1",
        title: null,
        lastStatus: "closed",
        updatedAt: AT,
        lastActivityAt: AT,
      },
      {
        id: "agent-running",
        provider: "claude",
        workspaceId: "ws-1",
        title: null,
        lastStatus: "running",
        updatedAt: AT,
        lastActivityAt: AT,
      },
    ],
    skills: [
      {
        name: "billing",
        description: null,
        folder: ".agents/skills",
        path: "/tmp/p1/.agents/skills/billing",
      },
    ],
    frameworks: ["react"],
    ...over,
  };
}

describe("buildInspection", () => {
  it("carries the summary, the workspaces, the agents and the skills of the folder", () => {
    const inspection = buildInspection(input());
    expect(inspection).toMatchObject({
      projectId: "p1",
      rootPath: "/tmp/p1",
      displayName: "P1",
      kind: "non_git",
      folderExists: true,
      frameworks: ["react"],
      truncated: false,
    });
    expect(inspection.workspaces[0]).toMatchObject({
      workspaceId: "ws-1",
      displayName: "Main",
      branch: "main",
      archived: false,
    });
    expect(inspection.agents[0]).toMatchObject({
      agentId: "agent-1",
      archived: false,
      status: "done",
    });
    // The statuses are the journal's, not a stamp of done.
    expect(inspection.agents[1]).toMatchObject({ agentId: "agent-running", status: "running" });
    expect(inspection.skills[0]?.name).toBe("billing");
  });

  it("fifty workspaces and fifty agents at most with truncated", () => {
    const fiftyOne = Array.from({ length: PROJECT_INSPECTION_MAX + 1 }, (_, index) => ({
      workspaceId: `ws-${index}`,
      displayName: `Workspace ${index}`,
      cwd: "/tmp/p1",
      branch: null,
      archivedAt: null,
    }));
    const agents = Array.from({ length: PROJECT_INSPECTION_MAX + 2 }, (_, index) => ({
      id: `agent-${index}`,
      provider: "claude",
      title: null,
      lastStatus: "closed",
      updatedAt: AT,
      lastActivityAt: AT,
      archivedAt: index === 0 ? AT : null,
    }));
    const inspection = buildInspection(input({ workspaces: fiftyOne, agents }));
    expect(inspection.workspaces).toHaveLength(PROJECT_INSPECTION_MAX);
    expect(inspection.agents).toHaveLength(PROJECT_INSPECTION_MAX);
    expect(inspection.truncated).toBe(true);
    expect(inspection.agents[0]?.archived).toBe(true);
  });
});
