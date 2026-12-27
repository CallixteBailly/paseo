import { describe, expect, test } from "vitest";

import { RoutineRunEndSchema } from "../routines/types.js";
import { ScheduleCadenceSchema, ScheduleRunSchema } from "./types.js";

describe("ScheduleCadenceSchema", () => {
  test("accepts existing UTC cron cadence without a time zone", () => {
    expect(ScheduleCadenceSchema.parse({ type: "cron", expression: "0 9 * * *" })).toEqual({
      type: "cron",
      expression: "0 9 * * *",
    });
  });

  test("accepts timezone-aware cron cadence", () => {
    expect(
      ScheduleCadenceSchema.parse({
        type: "cron",
        expression: "0 9 * * *",
        timezone: "America/New_York",
      }),
    ).toEqual({
      type: "cron",
      expression: "0 9 * * *",
      timezone: "America/New_York",
    });
  });

  test("a cadence that runs once parses as the cron it is with its flag", () => {
    expect(
      ScheduleCadenceSchema.parse({ type: "cron", expression: "30 9 5 6 *", once: true }),
    ).toEqual({
      type: "cron",
      expression: "30 9 5 6 *",
      once: true,
    });
  });
});

describe("ScheduleRunSchema routine fields", () => {
  const baseRun = {
    id: "run-1",
    scheduledFor: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:01.000Z",
    endedAt: null,
    status: "running",
    agentId: null,
    output: null,
    error: null,
  };

  test("a run without its routine fields parses and one with them round trips", () => {
    const plain = ScheduleRunSchema.parse(baseRun);
    expect(plain).toEqual(baseRun);

    const full = ScheduleRunSchema.parse({
      ...baseRun,
      end: "done",
      reportHtml: "<h1>Up to date</h1>",
      recap: "- collected\n- no change",
      answer: "The folder is unchanged.",
      pending: { minutes: 45, note: "the build is running" },
      wakes: 2,
      unchanged: true,
      missed: null,
    });
    expect(full).toMatchObject({
      end: "done",
      reportHtml: "<h1>Up to date</h1>",
      recap: "- collected\n- no change",
      answer: "The folder is unchanged.",
      pending: { minutes: 45, note: "the build is running" },
      wakes: 2,
      unchanged: true,
      missed: null,
    });

    expect(ScheduleRunSchema.safeParse({ ...baseRun, end: "skipped" }).success).toBe(false);
  });

  test("the end values of a run are the ones of a routine run end", () => {
    for (const end of RoutineRunEndSchema.options) {
      expect(ScheduleRunSchema.safeParse({ ...baseRun, end }).success).toBe(true);
    }
    expect(ScheduleRunSchema.safeParse({ ...baseRun, end: "skipped" }).success).toBe(false);
  });
});
