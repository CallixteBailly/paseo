import { describe, expect, it } from "vitest";
import { buildOverview, outcomeOfLastRun, type OverviewSchedule } from "./project-overview.js";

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

  it("names the schedules that work in its folder", async () => {
    const input = baseInput();
    input.schedules = [
      {
        id: "s-in",
        name: "Nightly build",
        lastRunAt: AT,
        target: { type: "new-agent", config: { cwd: "/tmp/p1/packages/app", provider: "claude" } },
      },
      {
        id: "s-out",
        name: "Elsewhere",
        lastRunAt: null,
        target: { type: "new-agent", config: { cwd: "/tmp/other", provider: "claude" } },
      },
      { id: "s-agent", name: null, lastRunAt: null, target: { type: "agent", agentId: "agent-x" } },
    ];
    const items = await buildOverview(input);
    const p1 = items.find((item) => item.projectId === "p1")!;
    expect(p1.routineReports).toEqual([
      { scheduleId: "s-in", title: "Nightly build", lastRunAt: AT, outcome: null },
      { scheduleId: "s-agent", title: "s-agent", lastRunAt: null, outcome: null },
    ]);
    const p2 = items.find((item) => item.projectId === "p2")!;
    expect(p2.routineReports).toEqual([]);
  });

  it("the outcome of the last run reads as null while the routines owe the field", () => {
    expect(
      outcomeOfLastRun({
        id: "s",
        name: null,
        lastRunAt: null,
        target: { type: "agent", agentId: "a" },
      }),
    ).toBeNull();
  });
});
