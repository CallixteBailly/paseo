import { describe, expect, it } from "vitest";
import { deriveSlimeState, type SlimeAgentInput } from "./derive-slime-state";

function agent(overrides: Partial<SlimeAgentInput> = {}): SlimeAgentInput {
  return {
    id: "a1",
    status: "idle",
    title: null,
    lastActivityAt: "2026-12-27T10:00:00.000Z",
    pendingPermissions: 0,
    archived: false,
    ...overrides,
  };
}

describe("deriveSlimeState", () => {
  it("the voice state wins, then an approval, then an error, then a run, then standby, else idle", () => {
    const base = { schedules: [], ready: true };
    // The voice wins over every session.
    expect(
      deriveSlimeState({
        ...base,
        agents: [agent({ status: "error", pendingPermissions: 1 })],
        voice: "listening",
      }).mood,
    ).toBe("listening");
    expect(
      deriveSlimeState({
        ...base,
        agents: [agent({ status: "error", pendingPermissions: 1 })],
        voice: "speaking",
      }).mood,
    ).toBe("speaking");
    expect(
      deriveSlimeState({
        ...base,
        agents: [agent({ status: "error", pendingPermissions: 1 })],
        voice: "thinking",
      }).mood,
    ).toBe("thinking");
    // Then what waits for the owner.
    expect(
      deriveSlimeState({
        ...base,
        agents: [agent({ status: "error" }), agent({ id: "a2", pendingPermissions: 2 })],
        voice: "idle",
      }).mood,
    ).toBe("needs_approval");
    // Then what failed.
    expect(
      deriveSlimeState({
        ...base,
        agents: [agent({ status: "error" }), agent({ id: "a2", status: "running" })],
        voice: "idle",
      }).mood,
    ).toBe("error");
    // Then what runs.
    expect(
      deriveSlimeState({
        ...base,
        agents: [agent({ status: "running" })],
        voice: "idle",
      }).mood,
    ).toBe("working");
    // Then standby.
    expect(deriveSlimeState({ ...base, agents: [], voice: "standby" }).mood).toBe("standby");
    // Else idle.
    expect(deriveSlimeState({ ...base, agents: [agent()], voice: "idle" }).mood).toBe("idle");
    // A closed or archived agent counts for nothing.
    expect(
      deriveSlimeState({
        ...base,
        agents: [agent({ status: "error", archived: true }), agent({ id: "a2", status: "closed" })],
        voice: "idle",
      }).mood,
    ).toBe("idle");
  });

  it("the sessions are ranked and ten at most", () => {
    const late = "2026-12-27T11:00:00.000Z";
    const early = "2026-12-27T10:00:00.000Z";
    const agents: SlimeAgentInput[] = [
      agent({ id: "rest", status: "idle", lastActivityAt: late }),
      agent({ id: "run", status: "running", lastActivityAt: early }),
      agent({ id: "run2", status: "running", lastActivityAt: late }),
      agent({ id: "ask", pendingPermissions: 1, lastActivityAt: early }),
      agent({ id: "fail", status: "error", lastActivityAt: early }),
    ];
    for (let index = 0; index < 12; index += 1) {
      agents.push(agent({ id: `rest-${index}`, status: "idle", lastActivityAt: early }));
    }
    const state = deriveSlimeState({ agents, voice: "idle", schedules: [], ready: true });
    expect(state.sessions).toHaveLength(10);
    expect(state.sessions.map((session) => session.id)).toEqual([
      "ask",
      "run2",
      "run",
      "fail",
      "rest",
      "rest-0",
      "rest-1",
      "rest-10",
      "rest-11",
      "rest-2",
    ]);
    expect(state.counts).toEqual({ approvals: 1, running: 2, open: 4 });
    expect(state.badge).toEqual({ text: "1", tone: "approval" });
  });

  it("the badge falls back to the open sessions and stays beyond ninety-nine", () => {
    const state = deriveSlimeState({
      agents: Array.from({ length: 120 }, (_, index) =>
        agent({ id: `a${index}`, status: "running" }),
      ),
      voice: "idle",
      schedules: [],
      ready: true,
    });
    expect(state.badge).toEqual({ text: "99+", tone: "open" });
    expect(deriveSlimeState({ agents: [], voice: "idle", schedules: [], ready: true }).badge).toBe(
      null,
    );
  });

  it("the schedules become tasks and ready follows the replica", () => {
    const state = deriveSlimeState({
      agents: [],
      voice: "idle",
      schedules: [
        {
          id: "s1",
          title: "Weekly report",
          status: "active",
          nextRunAt: "2026-12-28T09:00:00.000Z",
          lastRunAt: "2026-12-21T09:00:00.000Z",
        },
        {
          id: "s2",
          title: "Backup",
          status: "completed",
          nextRunAt: null,
          lastRunAt: "2026-12-20T09:00:00.000Z",
        },
        { id: "s3", title: "Fresh", status: "active", nextRunAt: null, lastRunAt: null },
      ],
      ready: false,
    });
    expect(state.routines).toEqual([
      {
        scheduleId: "s1",
        title: "Weekly report",
        outcome: null,
        nextRunAt: "2026-12-28T09:00:00.000Z",
      },
      {
        scheduleId: "s2",
        title: "Backup",
        outcome: "done",
        nextRunAt: null,
      },
      { scheduleId: "s3", title: "Fresh", outcome: null, nextRunAt: null },
    ]);
    expect(state.ready).toBe(false);
  });
});
