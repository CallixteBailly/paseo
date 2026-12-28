import { describe, expect, it } from "vitest";
import type { ProjectListItem, ProjectRoutineReport } from "@getpaseo/protocol/projects/types";
import { routineChipsOf } from "./routine-chips";

function report(
  scheduleId: string,
  outcome: ProjectRoutineReport["outcome"],
): ProjectRoutineReport {
  return { scheduleId, title: scheduleId, lastRunAt: null, outcome };
}

function item(...routineReports: ProjectRoutineReport[]): ProjectListItem {
  return {
    projectId: "prj_demo",
    rootPath: "/tmp/demo",
    displayName: "demo",
    kind: "git",
    branch: null,
    folderExists: true,
    workspaceCount: 0,
    agentCount: 0,
    runningCount: 0,
    waitingCount: 0,
    failedCount: 0,
    lastActivityAt: "2026-12-28T00:00:00.000Z",
    links: [],
    found: [],
    servers: [],
    routineReports,
  };
}

describe("routineChipsOf", () => {
  it("answers an empty map while the overview has not arrived", () => {
    expect(routineChipsOf(undefined).size).toBe(0);
  });

  it("keys the chip of every routine that has an outcome by its schedule, across the projects", () => {
    const chips = routineChipsOf([
      item(report("sch_a", "done"), report("sch_b", null)),
      item(report("sch_c", "failed"), report("sch_d", "waiting")),
    ]);
    expect([...chips.keys()].sort()).toEqual(["sch_a", "sch_c", "sch_d"]);
    expect(chips.get("sch_a")).toEqual({ outcome: "done", tone: "success" });
    expect(chips.get("sch_c")).toEqual({ outcome: "failed", tone: "error" });
    expect(chips.get("sch_d")).toEqual({ outcome: "waiting", tone: "warning" });
  });

  it("tones an outcome it does not know as muted", () => {
    const unknown = report("sch_x", "later" as ProjectRoutineReport["outcome"]);
    expect(routineChipsOf([item(unknown)]).get("sch_x")).toEqual({
      outcome: "later",
      tone: "muted",
    });
  });
});
