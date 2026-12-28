import { describe, expect, it } from "vitest";
import type { ProjectInspection } from "@getpaseo/protocol/projects/types";
import { INSPECTION_LIST_MAX, projectInspectionView } from "./project-inspection-model";

function inspection(overrides: Partial<ProjectInspection> = {}): ProjectInspection {
  return {
    projectId: "prj-1",
    rootPath: "/Users/amy/dev/app",
    displayName: "app",
    kind: "git",
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-27T10:00:00.000Z",
    folderExists: true,
    workspaces: [],
    agents: [],
    skills: [],
    frameworks: [],
    truncated: false,
    ...overrides,
  };
}

function rows(count: number, id: (index: number) => string) {
  return Array.from({ length: count }, (_, index) => index).map((index) => ({
    key: id(index),
  }));
}

describe("the inspection of a project", () => {
  it("each list of the inspection says how many are missing", () => {
    const view = projectInspectionView(
      inspection({
        workspaces: rows(
          13,
          (index) => `ws-${index}`,
        ) as unknown as ProjectInspection["workspaces"],
        agents: rows(14, (index) => `agent-${index}`) as unknown as ProjectInspection["agents"],
        skills: rows(11, (index) => `skill-${index}`) as unknown as ProjectInspection["skills"],
        frameworks: Array.from({ length: 12 }, (_, index) => `framework-${index}`),
        truncated: true,
      }),
    );
    expect(view.displayPath).toBe("~/dev/app");
    expect(view.workspaces.shown).toHaveLength(INSPECTION_LIST_MAX);
    expect(view.workspaces.moreCount).toBe(3);
    expect(view.agents.shown).toHaveLength(INSPECTION_LIST_MAX);
    expect(view.agents.moreCount).toBe(4);
    expect(view.skills.shown).toHaveLength(INSPECTION_LIST_MAX);
    expect(view.skills.moreCount).toBe(1);
    expect(view.frameworks.shown).toHaveLength(INSPECTION_LIST_MAX);
    expect(view.frameworks.moreCount).toBe(2);
    // The daemon said its answer was cut; the tab keeps the word for its hint.
    expect(view.truncated).toBe(true);
  });

  it("lists that fit draw no line, and a missing folder is said", () => {
    const view = projectInspectionView(
      inspection({
        workspaces: rows(2, (index) => `ws-${index}`) as unknown as ProjectInspection["workspaces"],
        folderExists: false,
      }),
    );
    expect(view.workspaces.moreCount).toBe(0);
    expect(view.agents.moreCount).toBe(0);
    expect(view.skills.moreCount).toBe(0);
    expect(view.frameworks.moreCount).toBe(0);
    expect(view.folderExists).toBe(false);
  });
});
