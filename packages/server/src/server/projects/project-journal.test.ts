import { describe, expect, it } from "vitest";
import { PROJECT_JOURNAL_DONE_MAX, buildJournal, type JournalAgent } from "./project-journal.js";

const NOW = "2026-12-28T10:00:00.000Z";
const NAMES = new Map([["ws-1", "Main"]]);

function agent(id: string, over: Partial<JournalAgent> = {}): JournalAgent {
  return {
    id,
    provider: "claude",
    workspaceId: "ws-1",
    title: null,
    lastStatus: "closed",
    updatedAt: "2026-12-28T09:00:00.000Z",
    ...over,
  };
}

describe("buildJournal", () => {
  it("the latest activity first in each list", () => {
    const journal = buildJournal({
      projectId: "p1",
      agents: [
        agent("late-runner", { lastStatus: "running", lastActivityAt: "2026-12-28T09:59:00.000Z" }),
        agent("early-runner", {
          lastStatus: "running",
          lastActivityAt: "2026-12-28T09:30:00.000Z",
        }),
        agent("waiter", {
          requiresAttention: true,
          attentionReason: "permission",
          lastActivityAt: "2026-12-28T09:40:00.000Z",
        }),
        agent("done-late", { lastActivityAt: "2026-12-28T09:50:00.000Z" }),
        agent("done-early", { lastActivityAt: "2026-12-28T08:00:00.000Z" }),
      ],
      workspaceNames: NAMES,
      now: NOW,
    });
    expect(journal.running.map((entry) => entry.agentId)).toEqual(["late-runner", "early-runner"]);
    expect(journal.waiting.map((entry) => entry.agentId)).toEqual(["waiter"]);
    expect(journal.done.map((entry) => entry.agentId)).toEqual(["done-late", "done-early"]);
    expect(journal.moreDone).toBe(false);
    expect(journal.waiting[0]?.status).toBe("waiting_approval");
    expect(journal.running[0]?.status).toBe("running");
    expect(journal.running[0]?.workspaceName).toBe("Main");
  });

  it("fifteen done at most and moreDone", () => {
    const agents = Array.from({ length: PROJECT_JOURNAL_DONE_MAX + 3 }, (_, index) =>
      agent(`done-${index}`, {
        lastActivityAt: `2026-12-28T09:${String(10 + index).padStart(2, "0")}:00.000Z`,
      }),
    );
    const journal = buildJournal({ projectId: "p1", agents, workspaceNames: NAMES, now: NOW });
    expect(journal.done).toHaveLength(PROJECT_JOURNAL_DONE_MAX);
    expect(journal.moreDone).toBe(true);
    expect(journal.done[0]?.agentId).toBe(`done-${PROJECT_JOURNAL_DONE_MAX + 2}`);
  });

  it("an error ended its turn, and an agent that never ran rests", () => {
    const journal = buildJournal({
      projectId: "p1",
      agents: [
        agent("failed", { lastStatus: "error", lastActivityAt: "2026-12-28T09:00:00.000Z" }),
        agent("never-ran", { lastStatus: "idle" }),
      ],
      workspaceNames: NAMES,
      now: NOW,
    });
    expect(journal.done.map((entry) => [entry.agentId, entry.status])).toEqual([
      ["failed", "error"],
      ["never-ran", "rest"],
    ]);
  });
});
