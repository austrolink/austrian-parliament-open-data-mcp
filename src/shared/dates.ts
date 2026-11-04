import { addDays } from "../api/cache.js";
import { DAY_IN_MS } from "./constants.js";

export function timeOfDaySeconds(value: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/u.exec(value);
  if (match === null) return undefined;
  return (
    Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? "0")
  );
}

export function validateTimeRange(
  startTime: string | undefined,
  endTime: string | undefined,
): void {
  if (startTime === undefined && endTime === undefined) return;
  if (startTime === undefined || endTime === undefined) {
    throw new Error(
      "Provide both start_time and end_time for a time-of-day filter.",
    );
  }

  const start = timeOfDaySeconds(startTime);
  const end = timeOfDaySeconds(endTime);
  if (start === undefined || end === undefined) {
    throw new Error("Times must use HH:MM or HH:MM:SS in 24-hour format.");
  }
  if (end < start) {
    throw new Error(
      "end_time must be on or after start_time within the same day.",
    );
  }
}

/** A date in the YYYY-MM-DD format that exists in the calendar. */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function validateDateRange(
  startDate: string,
  endDate: string,
  maxDays = 366,
): void {
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!datePattern.test(startDate) || !datePattern.test(endDate)) {
    throw new Error("Dates must use the YYYY-MM-DD format.");
  }

  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (
    Number.isNaN(start.valueOf()) ||
    Number.isNaN(end.valueOf()) ||
    start.toISOString().slice(0, 10) !== startDate ||
    end.toISOString().slice(0, 10) !== endDate
  ) {
    throw new Error("The date range contains an invalid calendar date.");
  }
  if (end < start) {
    throw new Error("The end date must be on or after the start date.");
  }
  if (end.valueOf() - start.valueOf() > maxDays * DAY_IN_MS) {
    throw new Error(
      `The date range cannot exceed ${maxDays} days. Use a narrower range.`,
    );
  }
}

export function officialDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (/^\d{4}-\d{2}-\d{2}/u.test(value)) return value.slice(0, 10);
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/u.exec(value);
  return match === null ? undefined : `${match[3]}-${match[2]}-${match[1]}`;
}

/**
 * Parliament filter APIs treat the second date as exclusive and a single
 * date as open-ended, so inclusive ranges need the following day as end.
 */
export function apiDateRange(startDate: string, endDate: string): string[] {
  return [startDate, addDays(endDate, 1)];
}

export function dateRangesOverlap(
  leftStart: string | undefined,
  leftEnd: string | undefined,
  rightStart: string | undefined,
  rightEnd: string | undefined,
): boolean {
  return (
    (leftEnd === undefined ||
      rightStart === undefined ||
      leftEnd >= rightStart) &&
    (rightEnd === undefined || leftStart === undefined || rightEnd >= leftStart)
  );
}

export function dateRangeWithin(
  startDate: string,
  endDate: string,
  rangeStart: string | undefined,
  rangeEnd: string | undefined,
): { start: string; end: string } | undefined {
  const start =
    rangeStart === undefined || rangeStart < startDate ? startDate : rangeStart;
  const end = rangeEnd === undefined || rangeEnd > endDate ? endDate : rangeEnd;
  return start <= end ? { start, end } : undefined;
}

export function spansMoreThanOneYear(
  startDate: string,
  endDate: string,
): boolean {
  return Date.parse(endDate) - Date.parse(startDate) > 366 * DAY_IN_MS;
}
