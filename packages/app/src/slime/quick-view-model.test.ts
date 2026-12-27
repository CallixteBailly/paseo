import { describe, expect, it } from "vitest";
import type { SlimeRoutineItem } from "@getpaseo/protocol/slime/types";
import type { SlimeAgentInput } from "./derive-slime-state";
import {
  quickViewConversationCount,
  quickViewConversations,
  quickViewTasks,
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
});
