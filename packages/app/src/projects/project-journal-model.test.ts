import { describe, expect, it } from "vitest";
import type { ProjectJournal } from "@getpaseo/protocol/projects/types";
import { journalEntryStatusKey, journalIsEmpty, projectJournalView } from "./project-journal-model";

function entry(
  overrides: Partial<ProjectJournal["running"][number]> = {},
): ProjectJournal["running"][number] {
  return {
    agentId: "agent-1",
    title: "Fix the flaky test",
    provider: "claude",
    status: "running",
    workspaceId: "ws-1",
    workspaceName: "main",
    lastActivityAt: "2026-12-27T11:00:00.000Z",
    ...overrides,
  };
}

describe("the journal of a project", () => {
  it("the three lists of the journal and the line that says more", () => {
    const journal: ProjectJournal = {
      projectId: "prj-1",
      running: [entry({ agentId: "agent-run" })],
      waiting: [entry({ agentId: "agent-wait", status: "waiting_approval" })],
      done: [
        entry({ agentId: "agent-done", status: "done" }),
        entry({ agentId: "agent-rest", status: "rest" }),
      ],
      moreDone: true,
    };
    const view = projectJournalView(journal);
    expect(view.running.map((row) => row.agentId)).toEqual(["agent-run"]);
    expect(view.waiting.map((row) => row.agentId)).toEqual(["agent-wait"]);
    expect(view.done.map((row) => row.status)).toEqual(["done", "rest"]);
    // The daemon cut the ended list: the tab says more ended runs exist.
    expect(view.moreDone).toBe(true);
    expect(journalIsEmpty(view)).toBe(false);
  });

  it("an empty journal says so, and every state has its word", () => {
    const view = projectJournalView({
      projectId: "prj-1",
      running: [],
      waiting: [],
      done: [],
      moreDone: false,
    });
    expect(journalIsEmpty(view)).toBe(true);
    expect(journalEntryStatusKey("running")).toBe("projects.page.journal.status.running");
    expect(journalEntryStatusKey("waiting_approval")).toBe(
      "projects.page.journal.status.waiting_approval",
    );
    expect(journalEntryStatusKey("error")).toBe("projects.page.journal.status.error");
    expect(journalEntryStatusKey("done")).toBe("projects.page.journal.status.done");
    expect(journalEntryStatusKey("rest")).toBe("projects.page.journal.status.rest");
  });
});
