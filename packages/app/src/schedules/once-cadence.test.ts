import { describe, expect, it } from "vitest";
import {
  buildOnceCadence,
  isOnceCadence,
  onceSchedulePastError,
  parseOnceCadence,
} from "./once-cadence";

const NOW = Date.parse("2026-12-28T12:00:00");

describe("a task that runs once", () => {
  it("a date and a time give the cron of that minute with the flag", () => {
    const cadence = buildOnceCadence(
      { date: "2027-01-04", time: "09:05" },
      { timezone: "Europe/Paris" },
    );
    expect(cadence).toEqual({
      type: "cron",
      expression: "5 9 4 1 *",
      timezone: "Europe/Paris",
      once: true,
    });
    if (cadence === null) {
      throw new Error("the parts above read as a once cadence");
    }
    expect(isOnceCadence(cadence)).toBe(true);
    // The flag stays on through the form's normalization of the zone.
    expect(isOnceCadence({ type: "every", everyMs: 60_000 })).toBe(false);
    expect(isOnceCadence({ type: "cron", expression: "5 9 * * *", timezone: "UTC" })).toBe(false);
  });

  it("the parts read back from a flagged cadence, the year from the schedule's own moment", () => {
    const built = buildOnceCadence(
      { date: "2027-01-04", time: "09:05" },
      { timezone: "Europe/Paris" },
    );
    if (built === null) {
      throw new Error("the parts above read as a once cadence");
    }
    // The next run of the schedule names the year when it lands on the same month and day.
    expect(parseOnceCadence(built, "2027-01-04T08:00:00.000Z")).toEqual({
      date: "2027-01-04",
      time: "09:05",
    });
    // A reference on another day falls to this year; the fields are whole either way.
    expect(parseOnceCadence(built, "2026-06-01T08:00:00.000Z")?.time).toBe("09:05");
    // A cadence without the flag is not a once cadence.
    expect(parseOnceCadence({ type: "cron", expression: "5 9 4 1 *" }, null)).toBe(null);
    expect(parseOnceCadence({ type: "every", everyMs: 60_000 }, null)).toBe(null);
  });

  it("a time already passed is refused before it is sent", () => {
    const future = buildOnceCadence({ date: "2026-12-28", time: "12:01" }, { timezone: "UTC" });
    expect(future).not.toBe(null);
    expect(onceSchedulePastError({ date: "2026-12-28", time: "12:01" }, NOW)).toBe(null);
    // The same minute is already gone by the time it could start.
    expect(onceSchedulePastError({ date: "2026-12-28", time: "12:00" }, NOW)).toBe("once_passed");
    expect(onceSchedulePastError({ date: "2026-12-27", time: "08:00" }, NOW)).toBe("once_passed");
    // Half-typed fields say nothing yet; the form's own validation answers for them.
    expect(onceSchedulePastError({ date: "2026-12-28", time: "" }, NOW)).toBe(null);
    expect(onceSchedulePastError({ date: "", time: "09:00" }, NOW)).toBe(null);
  });
});
