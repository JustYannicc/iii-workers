import { DateTime, Option } from "effect";

// Resolve the earlier midnight when the clock repeats. For a gap,
// "earlier" lands on the preceding date. Its last millisecond gives
// the exact transition even when the gap starts before midnight.
export const dateStart = (
  year: number,
  month: number,
  day: number,
  timeZone: DateTime.TimeZone
): number | null => {
  const local = DateTime.makeZoned(
    { year, month, day },
    {
      timeZone,
      adjustForTimeZone: true,
      disambiguation: "earlier",
    }
  );
  if (Option.isNone(local)) {
    return null;
  }
  const matches = (instant: DateTime.Zoned) => {
    const parts = DateTime.toParts(instant);
    return parts.year === year && parts.month === month && parts.day === day;
  };
  if (matches(local.value)) {
    return DateTime.toEpochMillis(local.value);
  }
  const first = DateTime.addDuration(DateTime.endOf(local.value, "day"), 1);
  // A time zone can skip a whole civil date.
  return matches(first) ? DateTime.toEpochMillis(first) : null;
};

// Only advance a verified local boundary. A UTC millisecond duration from
// the previous day or month cannot predict a clock or month-length change.
export const nextBoundary = (
  at: number,
  cadence: "calendar_day" | "calendar_month",
  timeZone: string | undefined
): number | null => {
  if (timeZone === undefined || timeZone === "") {
    return null;
  }
  const local = DateTime.makeZoned(at, { timeZone });
  if (Option.isNone(local)) {
    return null;
  }
  const { year, month, day } = DateTime.toParts(local.value);
  if (
    (cadence === "calendar_month" && day !== 1) ||
    dateStart(year, month, day, local.value.zone) !== at
  ) {
    return null;
  }
  // Advance the date without carrying a delayed start into the next cycle.
  const next = DateTime.add(
    DateTime.makeUnsafe({ year, month, day }),
    cadence === "calendar_day" ? { days: 1 } : { months: 1 }
  );
  const target = DateTime.toPartsUtc(next);
  return dateStart(target.year, target.month, target.day, local.value.zone);
};

// A period can change length with the local clock. Validate its opening
// before assigning any observed debit to the new cycle. A provider that dates
// a fixed cycle up to `lead` late has opened it by the time we see it.
export const cycleStart = (
  window: {
    readonly cadence?: "fixed" | "calendar_day" | "calendar_month" | undefined;
    readonly timeZone?: string | undefined;
    readonly periodMs: number | null;
    readonly resetAt: number | null;
    readonly observedAt: number;
  },
  lead = 0
) => {
  const { cadence, timeZone, periodMs, resetAt, observedAt } = window;
  if (periodMs === null || resetAt === null || !cadence) {
    return;
  }
  const start = resetAt - periodMs;
  if (
    start > observedAt + (cadence === "fixed" ? lead : 0) ||
    (cadence !== "fixed" && nextBoundary(start, cadence, timeZone) !== resetAt)
  ) {
    return;
  }
  return Math.min(start, observedAt);
};
