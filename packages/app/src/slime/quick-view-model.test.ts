import { describe, expect, it } from "vitest";
import type { SlimeRoutineItem } from "@getpaseo/protocol/slime/types";
import type { SlimeAgentInput } from "./derive-slime-state";
import {
  quickViewConversationCount,
  quickViewConversations,
  quickViewOrderTarget,
  quickViewTasks,
  quickViewWorkspaceInputs,
  type QuickViewWorkspaceInput,
} from "./quick-view-model";

const NOW = "2026-12-27T12:00:00.000Z";

function agent(overrides: Partial<SlimeAgentInput & { serverId: string }> = {}): SlimeAgentInput & {
  serverId: string;
} {
  return {
    serverId: "srv",
    id: "a1",
    status: "idle",
    title: null,
    lastActivityAt: NOW,
    pendingPermissions: 0,
    archived: false,
    ...overrides,
  };
}

describe("the quick view model", () => {
  it("permissions first, then running, then waiting, then the failures of the hour, three at most", () => {
    const rows = quickViewConversations(
      [
        agent({ id: "rest", status: "idle" }),
        agent({ id: "run", status: "running" }),
        agent({ id: "old-failure", status: "error", lastActivityAt: "2026-12-27T08:00:00.000Z" }),
        agent({ id: "fresh-failure", status: "error", lastActivityAt: "2026-12-27T11:30:00.000Z" }),
        agent({ id: "ask", pendingPermissions: 1, lastActivityAt: "2026-12-27T10:00:00.000Z" }),
        agent({ id: "run2", status: "running", lastActivityAt: "2026-12-27T11:00:00.000Z" }),
        agent({ id: "wait", status: "idle", lastActivityAt: "2026-12-27T09:00:00.000Z" }),
      ],
      NOW,
    );
    expect(rows.map((row) => [row.agentId, row.group])).toEqual([
      ["ask", "permission"],
      ["run", "running"],
      ["run2", "running"],
    ]);
    // Three at most, whatever the groups hold: the header counts them all.
    expect(
      quickViewConversationCount(
        [
          agent({ id: "ask", pendingPermissions: 1 }),
          agent({ id: "run", status: "running" }),
          agent({ id: "wait", status: "idle" }),
          agent({
            id: "fresh-failure",
            status: "error",
            lastActivityAt: "2026-12-27T11:30:00.000Z",
          }),
          agent({ id: "old-failure", status: "error", lastActivityAt: "2026-12-27T08:00:00.000Z" }),
        ],
        NOW,
      ),
    ).toBe(4);
    // A failure older than an hour, a closed and an archived agent are off the list.
    expect(
      quickViewConversations(
        [
          agent({ id: "old-failure", status: "error", lastActivityAt: "2026-12-27T08:00:00.000Z" }),
          agent({ id: "closed", status: "closed" }),
          agent({ id: "archived", status: "running", archived: true }),
        ],
        NOW,
      ),
    ).toEqual([]);
  });

  it("the tasks with their next run and their outcome", () => {
    const routines: SlimeRoutineItem[] = [
      { scheduleId: "s3", title: "Never again", outcome: "done", nextRunAt: null },
      { scheduleId: "s2", title: "Soon", outcome: null, nextRunAt: "2026-12-27T13:00:00.000Z" },
      {
        scheduleId: "s1",
        title: "Sooner",
        outcome: "failed",
        nextRunAt: "2026-12-27T12:30:00.000Z",
      },
      { scheduleId: "s4", title: "Later", outcome: null, nextRunAt: "2026-12-28T09:00:00.000Z" },
    ];
    expect(quickViewTasks(routines)).toEqual([
      {
        scheduleId: "s1",
        title: "Sooner",
        nextRunAt: "2026-12-27T12:30:00.000Z",
        outcome: "failed",
      },
      { scheduleId: "s2", title: "Soon", nextRunAt: "2026-12-27T13:00:00.000Z", outcome: null },
      { scheduleId: "s4", title: "Later", nextRunAt: "2026-12-28T09:00:00.000Z", outcome: null },
      { scheduleId: "s3", title: "Never again", nextRunAt: null, outcome: "done" },
    ]);
  });

  it("without a project the order goes to the flow of a new workspace", () => {
    expect(
      quickViewOrderTarget({
        project: null,
        workspaces: [workspace({ workspaceId: "ws-1" })],
      }),
    ).toEqual({ kind: "new-workspace-flow" });
  });

  it("with a project chosen the order starts an agent in the first workspace of that project", () => {
    const project = { projectId: "prj-1", rootPath: "/home/amy/dev/app" };
    // A worktree of the project does not count: its folder is not the root.
    const target = quickViewOrderTarget({
      project,
      workspaces: [
        workspace({
          workspaceId: "ws-worktree",
          projectId: "prj-1",
          workspaceDirectory: "/home/amy/dev/app.worktrees/fix",
          lastActivityAt: "2026-12-27T11:59:00.000Z",
        }),
        workspace({
          workspaceId: "ws-older",
          projectId: "prj-1",
          workspaceDirectory: "/home/amy/dev/app",
          lastActivityAt: "2026-12-27T09:00:00.000Z",
        }),
        workspace({
          workspaceId: "ws-fresh",
          projectId: "prj-1",
          workspaceDirectory: "/home/amy/dev/app",
          lastActivityAt: "2026-12-27T11:58:00.000Z",
        }),
        workspace({
          workspaceId: "ws-other",
          projectId: "prj-2",
          workspaceDirectory: "/home/amy/dev/other",
        }),
      ],
    });
    expect(target).toEqual({
      kind: "workspace",
      workspaceId: "ws-fresh",
      projectId: "prj-1",
      sourceDirectory: "/home/amy/dev/app",
    });
  });

  it("an archived workspace of the project never receives the order", () => {
    const project = { projectId: "prj-1", rootPath: "/home/amy/dev/app" };
    const target = quickViewOrderTarget({
      project,
      workspaces: [
        workspace({
          workspaceId: "ws-archived",
          projectId: "prj-1",
          workspaceDirectory: "/home/amy/dev/app",
          lastActivityAt: "2026-12-27T11:59:00.000Z",
          archived: true,
        }),
        workspace({
          workspaceId: "ws-active",
          projectId: "prj-1",
          workspaceDirectory: "/home/amy/dev/app",
          lastActivityAt: "2026-12-27T09:00:00.000Z",
        }),
      ],
    });
    expect(target).toEqual({
      kind: "workspace",
      workspaceId: "ws-active",
      projectId: "prj-1",
      sourceDirectory: "/home/amy/dev/app",
    });
  });

  it("the composer marks a workspace whose archive is in flight as archived", () => {
    const inputs = quickViewWorkspaceInputs([
      {
        id: "ws-live",
        projectId: "prj-1",
        workspaceDirectory: "/home/amy/dev/app",
        lastUserMessageAt: null,
        createdAt: null,
        archivingAt: null,
      },
      {
        id: "ws-leaving",
        projectId: "prj-1",
        workspaceDirectory: "/home/amy/dev/app",
        lastUserMessageAt: null,
        createdAt: null,
        archivingAt: "2026-12-27T12:00:00.000Z",
      },
    ]);
    // An archive that still runs marks the row, and the order skips it.
    expect(inputs.map((input) => [input.workspaceId, input.archived])).toEqual([
      ["ws-live", false],
      ["ws-leaving", true],
    ]);
    const target = quickViewOrderTarget({
      project: { projectId: "prj-1", rootPath: "/home/amy/dev/app" },
      workspaces: inputs,
    });
    expect(target).toEqual({
      kind: "workspace",
      workspaceId: "ws-live",
      projectId: "prj-1",
      sourceDirectory: "/home/amy/dev/app",
    });
  });

  it("a chosen project without a workspace at its root opens the New workspace flow with it picked", () => {
    const project = { projectId: "prj-1", rootPath: "/home/amy/dev/app" };
    expect(
      quickViewOrderTarget({
        project,
        workspaces: [workspace({ workspaceId: "ws-1", projectId: "prj-2" })],
      }),
    ).toEqual({
      kind: "new-workspace-for-project",
      projectId: "prj-1",
      sourceDirectory: "/home/amy/dev/app",
    });
  });
});

function workspace(overrides: Partial<QuickViewWorkspaceInput> = {}): QuickViewWorkspaceInput {
  return {
    workspaceId: "ws-1",
    projectId: null,
    workspaceDirectory: "/home/amy/dev/app",
    lastActivityAt: null,
    createdAt: null,
    archived: false,
    ...overrides,
  };
}
