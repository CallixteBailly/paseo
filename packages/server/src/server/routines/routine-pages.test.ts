import { describe, expect, test } from "vitest";
import type { ScheduleRun } from "@getpaseo/protocol/schedule/types";
import {
  computeChanges,
  entriesOfRuns,
  countsOfRuns,
  outcomeOfRun,
  buildPageDocument,
} from "./routine-pages.js";

function runOf(parts: Partial<ScheduleRun>): ScheduleRun {
  return {
    id: "run-1",
    scheduledFor: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:01.000Z",
    endedAt: "2026-01-01T00:05:00.000Z",
    status: "succeeded",
    agentId: null,
    output: null,
    error: null,
    end: "done",
    recap: "- collected",
    reportHtml: "<h1>Up to date</h1>",
    ...parts,
  };
}

describe("the page of a routine", () => {
  test("a run reads on the page as it ended", () => {
    expect(outcomeOfRun(runOf({}))).toBe("done");
    expect(outcomeOfRun(runOf({ unchanged: true }))).toBe("unchanged");
    expect(outcomeOfRun(runOf({ end: "pending", pending: { minutes: 30, note: "build" } }))).toBe(
      "pending",
    );
    expect(outcomeOfRun(runOf({ end: "silent" }))).toBe("silent");
    expect(outcomeOfRun(runOf({ status: "failed", error: "boom" }))).toBe("failed");
    expect(
      outcomeOfRun(
        runOf({
          status: "failed",
          missed:
            "Missed while the machine was not yet awake for long (planned for x, seen awake at y).",
        }),
      ),
    ).toBe("missed");
    expect(outcomeOfRun(runOf({ status: "running", endedAt: null }))).toBe("running");
  });

  test("the counts count every run by its outcome", () => {
    const runs = [
      runOf({ id: "a" }),
      runOf({ id: "b", unchanged: true }),
      runOf({ id: "c", end: "pending", pending: { minutes: 5, note: "x" } }),
      runOf({ id: "d", end: "silent", reportHtml: null }),
      runOf({ id: "e", status: "failed", end: "failed", reportHtml: null }),
      runOf({
        id: "f",
        status: "failed",
        missed:
          "Missed while the machine was not yet awake for long (planned for x, seen awake at y).",
      }),
    ];

    expect(countsOfRuns(runs)).toEqual({ done: 2, failed: 1, pending: 1, silent: 1, missed: 1 });
    expect(entriesOfRuns(runs).map((entry) => entry.outcome)).toEqual([
      "done",
      "unchanged",
      "pending",
      "silent",
      "failed",
      "missed",
    ]);
  });

  test("the changes are the lines the page gained and lost", () => {
    const before = ["<h1>Up to date</h1>", "<p>Files: 41</p>"];
    const after = ["<h1>Up to date</h1>", "<p>Files: 42</p>", "<p>One new file.</p>"];

    const changes = computeChanges(before.join("\n"), after.join("\n"));

    // The diff reads the words of the pages, not their source.
    expect(changes.added).toEqual(["Files: 42", "One new file."]);
    expect(changes.removed).toEqual(["Files: 41"]);
  });

  test("the document of the page carries no script and loads nothing", () => {
    const document = buildPageDocument("Watch the folder", "<h1>Up to date</h1>");

    expect(document).toContain("<title>Watch the folder</title>");
    expect(document).toContain("<h1>Up to date</h1>");
    expect(document).toContain("Content-Security-Policy");
    expect(document).not.toContain("<script");
    expect(document).not.toContain("http://");
    expect(document).not.toContain("https://");
    expect(document).not.toContain("\u2014");
  });
});
