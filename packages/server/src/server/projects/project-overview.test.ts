import { describe, expect, it } from "vitest";
import type { ScheduleRun } from "@getpaseo/protocol/schedule/types";
import {
  buildOverview,
  latestRun,
  outcomeOfLastRun,
  type OverviewSchedule,
} from "./project-overview.js";

const NOW = "2026-12-28T10:00:00.000Z";
const AT = "2026-12-28T09:00:00.000Z";

function baseInput() {
  return {
    projects: [
      {
        projectId: "p1",
        rootPath: "/tmp/p1",
        displayName: "P1",
        kind: "non_git" as const,
        updatedAt: AT,
      },
      {
        projectId: "p2",
        rootPath: "/tmp/p2",
        displayName: "P2",
        kind: "git" as const,
        updatedAt: "2026-12-28T09:30:00.000Z",
      },
    ],
    workspaces: [
      { workspaceId: "ws-1", projectId: "p1", archivedAt: null },
      { workspaceId: "ws-2", projectId: "p2", archivedAt: null },
      { workspaceId: "ws-archived", projectId: "p1", archivedAt: AT },
    ],
    agentsOf: async (ids: readonly string[]) =>
      agentsById.filter((agent) => ids.includes(agent.workspaceId ?? "")),
    agentCwd: async (agentId: string) => (agentId === "agent-x" ? "/tmp/p1" : null),
    schedules: [] as OverviewSchedule[],
    branchOf: async (rootPath: string) => (rootPath === "/tmp/p2" ? "main" : null),
    folderExists: async () => true,
    settingsOf: () => ({
      instructions: "",
      businessLogic: "",
      dataSchema: "",
      defaultProvider: null,
      productionBranch: null,
      links: [],
      skillScope: { sources: [], skills: [], excluded: [], notes: [], setBy: null },
      briefing: true,
      updatedAt: AT,
    }),
    serversOf: () => [],
    foundOf: () => [],
    now: NOW,
  };
}

const agentsById = [
  {
    id: "runner",
    provider: "claude",
    workspaceId: "ws-1",
    lastStatus: "running",
    updatedAt: AT,
    lastActivityAt: "2026-12-28T09:59:00.000Z",
  },
  {
    id: "waiter",
    provider: "claude",
    workspaceId: "ws-1",
    lastStatus: "idle",
    requiresAttention: true,
    attentionReason: "permission",
    updatedAt: AT,
    lastActivityAt: "2026-12-28T09:58:00.000Z",
  },
  {
    id: "failed",
    provider: "claude",
    workspaceId: "ws-1",
    lastStatus: "error",
    updatedAt: AT,
    lastActivityAt: "2026-12-28T09:45:00.000Z",
  },
  {
    id: "old-failure",
    provider: "claude",
    workspaceId: "ws-1",
    lastStatus: "error",
    updatedAt: AT,
    lastActivityAt: "2026-12-28T05:00:00.000Z",
  },
  {
    id: "internal",
    provider: "claude",
    workspaceId: "ws-1",
    lastStatus: "running",
    internal: true,
    updatedAt: AT,
    lastActivityAt: "2026-12-28T09:59:30.000Z",
  },
  {
    id: "idle-p2",
    provider: "codex",
    workspaceId: "ws-2",
    lastStatus: "closed",
    updatedAt: AT,
    lastActivityAt: "2026-12-28T09:55:00.000Z",
  },
];

describe("buildOverview", () => {
  it("ranks by the latest activity of its agents", async () => {
    const items = await buildOverview(baseInput());
    expect(items.map((item) => item.projectId)).toEqual(["p1", "p2"]);
    expect(items[0]?.lastActivityAt).toBe("2026-12-28T09:59:00.000Z");
    // The second project's agent ended at 09:55, before the first one's latest.
    expect(items[1]?.lastActivityAt).toBe("2026-12-28T09:55:00.000Z");
    expect(items[1]?.branch).toBe("main");
    expect(items[0]?.branch).toBeNull();
  });

  it("counts what runs, what waits and what failed in the last hour", async () => {
    const items = await buildOverview(baseInput());
    const p1 = items.find((item) => item.projectId === "p1")!;
    expect(p1.runningCount).toBe(1);
    expect(p1.waitingCount).toBe(1);
    expect(p1.failedCount).toBe(1);
    expect(p1.agentCount).toBe(4);
    expect(p1.workspaceCount).toBe(1);
    const p2 = items.find((item) => item.projectId === "p2")!;
    expect(p2.runningCount).toBe(0);
    expect(p2.waitingCount).toBe(0);
    expect(p2.failedCount).toBe(0);
  });

  it("leaves an archived project out", async () => {
    // The archived one is passed in: the module itself leaves it out.
    const items = await buildOverview({
      ...baseInput(),
      projects: [
        {
          projectId: "p1",
          rootPath: "/tmp/p1",
          displayName: "P1",
          kind: "non_git" as const,
          updatedAt: AT,
        },
        {
          projectId: "p-gone",
          rootPath: "/tmp/gone",
          displayName: "Gone",
          kind: "git" as const,
          updatedAt: AT,
          archivedAt: AT,
        },
      ],
    });
    expect(items.map((item) => item.projectId)).toEqual(["p1"]);
  });

  it("names the schedules that work in its folder, with the outcome of their last run", async () => {
    const input = baseInput();
    input.schedules = [
      {
        id: "s-in",
        name: "Nightly build",
        lastRunAt: AT,
        target: { type: "new-agent", config: { cwd: "/tmp/p1/packages/app", provider: "claude" } },
        lastRun: runWith({ status: "succeeded", end: "done", unchanged: true }),
      },
      {
        id: "s-out",
        name: "Elsewhere",
        lastRunAt: null,
        target: { type: "new-agent", config: { cwd: "/tmp/other", provider: "claude" } },
        lastRun: null,
      },
      {
        id: "s-agent",
        name: null,
        lastRunAt: null,
        target: { type: "agent", agentId: "agent-x" },
        lastRun: null,
      },
    ];
    const items = await buildOverview(input);
    const p1 = items.find((item) => item.projectId === "p1")!;
    expect(p1.routineReports).toEqual([
      { scheduleId: "s-in", title: "Nightly build", lastRunAt: AT, outcome: "unchanged" },
      { scheduleId: "s-agent", title: "s-agent", lastRunAt: null, outcome: null },
    ]);
    const p2 = items.find((item) => item.projectId === "p2")!;
    expect(p2.routineReports).toEqual([]);
  });

  it("a schedule that never ran reads without an outcome", () => {
    expect(outcomeOfLastRun(scheduleWith(null))).toBeNull();
  });

  it("the outcome of the last run follows how it ended", () => {
    expect(outcomeOfLastRun(scheduleWith(runWith({ status: "running" })))).toBe("running");
    expect(outcomeOfLastRun(scheduleWith(runWith({ end: "done" })))).toBe("done");
    // A run whose page did not change reads unchanged.
    expect(outcomeOfLastRun(scheduleWith(runWith({ end: "done", unchanged: true })))).toBe(
      "unchanged",
    );
    for (const end of ["pending", "silent", "failed", "cancelled", "unfinished"] as const) {
      expect(outcomeOfLastRun(scheduleWith(runWith({ end })))).toBe(end);
    }
  });

  it("a missed occurrence reads missed, never failed", () => {
    const sentence = "The Mac was asleep on Tuesday at 8:00.";
    expect(outcomeOfLastRun(scheduleWith(runWith({ status: "failed", missed: sentence })))).toBe(
      "missed",
    );
  });

  it("a run that keeps no end reads failed when it failed, and without an outcome otherwise", () => {
    // Written by a daemon or a feature that keeps no routine field on its runs.
    expect(outcomeOfLastRun(scheduleWith(runWith({ status: "failed", end: null })))).toBe("failed");
    expect(outcomeOfLastRun(scheduleWith(runWith({ end: null })))).toBeNull();
    expect(outcomeOfLastRun(scheduleWith(runWith({})))).toBeNull();
  });

  it("the last run is the one that started last, the later of two that started together", () => {
    expect(latestRun([])).toBeNull();
    const first = { ...runWith({ end: "silent" }), id: "run-1" };
    const second = { ...runWith({ end: "done" }), id: "run-2" };
    const third = {
      ...runWith({ end: "failed" }),
      id: "run-3",
      startedAt: "2026-12-28T09:30:00.000Z",
    };
    // Kept in the order they were written, or not: what counts is when a run started.
    expect(latestRun([first, second, third])?.id).toBe("run-3");
    expect(latestRun([third, first, second])?.id).toBe("run-3");
    const twin = { ...second, id: "run-2b" };
    expect(latestRun([first, second, twin])?.id).toBe("run-2b");
  });
});

/** A run of a schedule, as the daemon writes it, with the routine fields the test names. */
function runWith(fields: Partial<ScheduleRun>): ScheduleRun {
  return {
    id: "run-1",
    scheduledFor: AT,
    startedAt: AT,
    endedAt: AT,
    status: "succeeded",
    agentId: null,
    output: null,
    error: null,
    ...fields,
  };
}

function scheduleWith(lastRun: ScheduleRun | null): OverviewSchedule {
  return {
    id: "s",
    name: null,
    lastRunAt: lastRun === null ? null : lastRun.startedAt,
    lastRun,
    target: { type: "agent", agentId: "a" },
  };
}
