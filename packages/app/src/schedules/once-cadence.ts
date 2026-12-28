import type { ScheduleCadence } from "@getpaseo/protocol/schedule/types";

/**
 * A task that runs once: the date and a time the owner picks become the cron of that minute with
 * the flag of the protocol, in the zone of the device. Pure so a test reads it: the cron built
 * from the parts, the parts read back from a flagged cadence, and the refusal of a time that has
 * already passed, said before anything is sent.
 */

type CronCadence = Extract<ScheduleCadence, { type: "cron" }>;

export interface OnceScheduleParts {
  /** `YYYY-MM-DD`, as a date input holds it. */
  date: string;
  /** `HH:MM`, as a time input holds it. */
  time: string;
}

export interface OnceScheduleZone {
  /** The zone of the device, as the cron carries it. */
  timezone: string;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(\d{2}):(\d{2})$/;

/**
 * The cron of that minute with the flag, or null when the parts do not read as a date and a time.
 * The expression is `m h d mo *`: one minute of one day, no zone field in the expression itself.
 */
export function buildOnceCadence(
  parts: OnceScheduleParts,
  zone: OnceScheduleZone,
): CronCadence | null {
  const date = DATE_PATTERN.exec(parts.date);
  const time = TIME_PATTERN.exec(parts.time);
  if (date === null || time === null) {
    return null;
  }
  const [, , month, day] = date;
  const [, hour, minute] = time;
  const hourNum = Number.parseInt(hour ?? "", 10);
  const minuteNum = Number.parseInt(minute ?? "", 10);
  const monthNum = Number.parseInt(month ?? "", 10);
  const dayNum = Number.parseInt(day ?? "", 10);
  if (hourNum < 0 || hourNum > 23 || minuteNum < 0 || minuteNum > 59) {
    return null;
  }
  return {
    type: "cron",
    expression: `${minuteNum} ${hourNum} ${dayNum} ${monthNum} *`,
    timezone: zone.timezone,
    once: true,
  };
}

/** Narrows to a cadence that carries the once flag. */
export function isOnceCadence(
  cadence: ScheduleCadence,
): cadence is Extract<ScheduleCadence, { type: "cron" }> & { once: true } {
  return cadence.type === "cron" && cadence.once === true;
}

/**
 * The parts of a flagged cadence, read back for the form. The cron carries no year: it comes from
 * `referenceIso` (the schedule's next run, last run or creation) when that moment lands on the
 * same month and day, else from now. Null when the cadence is not a once cadence or its
 * expression does not read as a fixed minute of one day.
 */
export function parseOnceCadence(
  cadence: ScheduleCadence,
  referenceIso: string | null | undefined,
): OnceScheduleParts | null {
  if (!isOnceCadence(cadence)) {
    return null;
  }
  const fields = cadence.expression.trim().split(/\s+/);
  const parts = onceFieldsOf(fields);
  if (parts === null) {
    return null;
  }
  const year = referenceYearOf(referenceIso, parts.month, parts.day);
  return {
    date: `${year}-${pad2(parts.month)}-${pad2(parts.day)}`,
    time: `${pad2(parts.hour)}:${pad2(parts.minute)}`,
  };
}

/** The minute, hour, day and month of a fixed once expression, or null when it is not one. */
export function onceFieldsOf(
  fields: readonly string[],
): { hour: number; minute: number; day: number; month: number } | null {
  if (fields.length !== 5) {
    return null;
  }
  const [minute, hour, day, month, dayOfWeek] = fields;
  // A once expression fixes the minute, the hour and the date, and leaves the weekday out.
  if (dayOfWeek !== "*" || month === "*" || day === "*") {
    return null;
  }
  const parsed = minuteAndHourOf(minute, hour);
  const date = dayAndMonthOf(day, month);
  return parsed !== null && date !== null ? { ...parsed, ...date } : null;
}

function minuteAndHourOf(
  minute: string | undefined,
  hour: string | undefined,
): { hour: number; minute: number } | null {
  if (!/^\d+$/.test(minute ?? "") || !/^\d+$/.test(hour ?? "")) {
    return null;
  }
  const hourNum = Number.parseInt(hour ?? "", 10);
  const minuteNum = Number.parseInt(minute ?? "", 10);
  if (hourNum < 0 || hourNum > 23 || minuteNum < 0 || minuteNum > 59) {
    return null;
  }
  return { hour: hourNum, minute: minuteNum };
}

function dayAndMonthOf(
  day: string | undefined,
  month: string | undefined,
): {
  day: number;
  month: number;
} | null {
  const monthNum = Number.parseInt(month ?? "", 10);
  const dayNum = Number.parseInt(day ?? "", 10);
  if (monthNum < 1 || monthNum > 12 || dayNum < 1 || dayNum > 31) {
    return null;
  }
  return { day: dayNum, month: monthNum };
}

/** The year of the reference moment when it lands on the same month and day, else this year. */
function referenceYearOf(
  referenceIso: string | null | undefined,
  month: number,
  day: number,
): number {
  const reference =
    referenceIso === null || referenceIso === undefined ? null : new Date(referenceIso);
  if (reference !== null && !Number.isNaN(reference.getTime())) {
    if (reference.getMonth() + 1 === month && reference.getDate() === day) {
      return reference.getFullYear();
    }
  }
  return new Date().getFullYear();
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/**
 * The form says a passed time before it sends: the daemon would refuse it with its own sentence.
 * Null when the parts are whole and the moment is still to come, or when the parts are not whole
 * enough to say anything yet.
 */
export function onceSchedulePastError(
  parts: OnceScheduleParts,
  nowMs: number,
): "once_passed" | "once_too_far" | null {
  const date = DATE_PATTERN.exec(parts.date);
  const time = TIME_PATTERN.exec(parts.time);
  if (date === null || time === null) {
    return null;
  }
  const [, year, month, day] = date;
  const [, hour, minute] = time;
  const at = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00`);
  if (Number.isNaN(at)) {
    return null;
  }
  if (at <= nowMs) {
    return "once_passed";
  }
  // A cron carries no year: past a year ahead the task would run at the nearer occurrence of
  // its month and day, never at the picked date, so the form refuses it.
  if (at > nowMs + 366 * 24 * 60 * 60_000) {
    return "once_too_far";
  }
  return null;
}
