import { DateTime } from "effect";

export interface Range {
  readonly from: number;
  readonly to: number;
}

export const reportZone = () => process.env.LEDGER_ZONE ?? "UTC";

const boundaries = (now: number, zone: string) => {
  const end = DateTime.startOf(
    DateTime.makeZonedUnsafe(now, { timeZone: zone }),
    "day"
  );
  // A skipped midnight can put today's start at 01:00. Resolve each
  // date's own start instead of carrying that hour into earlier days.
  return (before: number) =>
    DateTime.toEpochMillis(
      DateTime.startOf(DateTime.subtract(end, { days: before }), "day")
    );
};

export const calendars = (now: number, days: number, zone: string) => {
  const boundary = boundaries(now, zone);
  return Array.from({ length: days * 2 }, (_, i) => {
    const before = days * 2 - i;
    return { from: boundary(before), to: boundary(before - 1) };
  });
};

export const reportDay = (now: number) => {
  const boundary = boundaries(now, reportZone());
  return { from: boundary(0), to: boundary(-1) };
};

export interface Enrollment {
  readonly intervals: readonly (Range & {
    readonly enrolled: number;
    readonly team: string;
  })[];
  readonly since: number;
}

// Weight membership changes by elapsed fractions of each local day, including short/long days.
export const personDays = (
  days: readonly Range[],
  enrollment: Enrollment | null,
  active: ReadonlySet<string>
) => {
  const start = days[0]?.from;
  const end = days.at(-1)?.to;
  if (
    !enrollment ||
    start === undefined ||
    end === undefined ||
    enrollment.since > start
  ) {
    return null;
  }
  const teams = Map.groupBy(
    enrollment.intervals.filter((i) => i.to > start && i.from < end),
    (i) => i.team
  );
  if (!teams.size || [...active].some((team) => !teams.has(team))) {
    return null;
  }
  let total = 0;
  for (const intervals of teams.values()) {
    let cursor = start;
    for (const interval of intervals.toSorted((a, b) => a.from - b.from)) {
      if (
        interval.enrolled < 0 ||
        !Number.isSafeInteger(interval.enrolled) ||
        Math.max(start, interval.from) !== cursor ||
        interval.to <= cursor
      ) {
        return null;
      }
      cursor = Math.min(end, interval.to);
      for (const { from, to } of days) {
        const duration = Math.max(
          0,
          Math.min(to, interval.to) - Math.max(from, interval.from)
        );
        total += (interval.enrolled * duration) / (to - from);
      }
    }
    if (cursor !== end) {
      return null;
    }
  }
  return total;
};
