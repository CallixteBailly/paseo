import { describe, expect, test } from "vitest";
import { ROUTINE_LIMITS } from "@getpaseo/protocol/routines/types";
import { buildMissedSentence } from "../schedule/service.js";
import { buildClosingNote } from "./closing-note.js";
import { classifyRunEnd, parseClosingBlocks, type ParsedClosingBlocks } from "./routine-rules.js";

const EMPTY_BLOCKS: ParsedClosingBlocks = {
  reportHtml: null,
  recap: null,
  pending: null,
  proposals: [],
};

describe("closing blocks of a routine answer", () => {
  test("reads a report, a recap and proposals", () => {
    const answer = [
      "I checked the folder.",
      "",
      "```report",
      "<h1>Up to date</h1>",
      '<p class="r-lead">Nothing changed since the last run.</p>',
      "```",
      "",
      "```recap",
      "- collected the folder",
      "- nothing changed",
      "```",
      "",
      "```proposals",
      JSON.stringify([
        {
          title: "Check twice a day",
          why: "The folder changes often.",
          order: "Add an evening run and report both.",
          patch: { name: "Evening check", prompt: "Check the folder in the evening." },
          acceptance: ["A run happens in the evening"],
          verifyCommand: "ls folder",
        },
      ]),
      "```",
    ].join("\n");

    const parsed = parseClosingBlocks(answer);

    expect(parsed.reportHtml).toContain("<h1>Up to date</h1>");
    expect(parsed.reportHtml).toContain('<p class="r-lead">');
    expect(parsed.recap).toBe("- collected the folder\n- nothing changed");
    expect(parsed.pending).toBeNull();
    expect(parsed.proposals).toHaveLength(1);
    expect(parsed.proposals[0]).toMatchObject({
      title: "Check twice a day",
      why: "The folder changes often.",
      order: "Add an evening run and report both.",
      patch: { name: "Evening check", prompt: "Check the folder in the evening." },
      acceptance: ["A run happens in the evening"],
      verifyCommand: "ls folder",
    });
  });

  test("the last block of each kind wins", () => {
    const answer = [
      "```recap",
      "- first recap",
      "```",
      "",
      "```report",
      "<h1>First</h1>",
      "```",
      "",
      "```recap",
      "- second recap",
      "```",
    ].join("\n");

    const parsed = parseClosingBlocks(answer);

    expect(parsed.recap).toBe("- second recap");
    expect(parsed.reportHtml).toBe("<h1>First</h1>");
  });

  test("reads a pending block of at most 720 minutes", () => {
    const minutes = parseClosingBlocks(
      ["```pending", "45 the build is still running", "```"].join("\n"),
    ).pending;
    expect(minutes).toEqual({ minutes: 45, note: "the build is still running" });

    const tooLong = parseClosingBlocks(
      ["```pending", "5000 minutes of collection", "```"].join("\n"),
    ).pending;
    expect(tooLong?.minutes).toBe(ROUTINE_LIMITS.pendingMaxMinutes);
    expect(tooLong?.note).toBe("of collection");
  });

  test("ignores a block that does not parse", () => {
    const broken = parseClosingBlocks(
      ["```proposals", "{ this is not json", "```", "", "```pending", "", "```"].join("\n"),
    );
    expect(broken.proposals).toEqual([]);
    expect(broken.pending).toBeNull();

    // A block that never closes is not read.
    const unclosed = parseClosingBlocks(["before", "```report", "<h1>Left open</h1>"].join("\n"));
    expect(unclosed.reportHtml).toBeNull();

    const empty = parseClosingBlocks("A plain answer with no block at all.");
    expect(empty).toEqual(EMPTY_BLOCKS);
  });

  test.each([
    {
      name: "a failed run ends failed",
      input: { error: "the run failed", canceled: false },
      expected: "failed",
    },
    {
      name: "a cancelled run ends cancelled",
      input: { error: null, canceled: true },
      expected: "cancelled",
    },
    {
      name: "a cancelled run ends cancelled even when its turn also failed",
      input: { error: "Scheduled agent 7 was canceled", canceled: true },
      expected: "cancelled",
    },
    {
      name: "a pending run ends pending",
      input: {
        error: null,
        canceled: false,
        parsed: { ...EMPTY_BLOCKS, pending: { minutes: 30, note: "still running" } },
      },
      expected: "pending",
    },
    {
      name: "a run with a report ends done",
      input: {
        error: null,
        canceled: false,
        parsed: { ...EMPTY_BLOCKS, reportHtml: "<h1>Done</h1>" },
      },
      expected: "done",
    },
    {
      name: "nothing written ends silent",
      input: { error: null, canceled: false },
      expected: "silent",
    },
  ])("$name", ({ input, expected }) => {
    const parsed = "parsed" in input ? (input.parsed as ParsedClosingBlocks) : EMPTY_BLOCKS;
    expect(classifyRunEnd({ error: input.error, canceled: input.canceled, parsed })).toBe(expected);
  });

  test("the closing note names its four blocks", () => {
    const note = buildClosingNote();

    expect(note).toContain("`report`");
    expect(note).toContain("`recap`");
    expect(note).toContain("`pending`");
    expect(note).toContain("`proposals`");
    expect(note).toContain("fenced code blocks");
    expect(note).toContain("the only thing the daemon reads");
    expect(note).toContain(String(ROUTINE_LIMITS.proposalsPerAnswer));
    expect(note).not.toContain("\u2014");
  });

  test("the sentence of a missed occurrence names the planned time", () => {
    const sentence = buildMissedSentence("2026-01-01T00:01:00.000Z", "2026-01-01T00:05:00.000Z");

    expect(sentence).toContain("2026-01-01T00:01:00.000Z");
    expect(sentence).toContain("2026-01-01T00:05:00.000Z");
    expect(sentence).not.toContain("\u2014");
  });
});
