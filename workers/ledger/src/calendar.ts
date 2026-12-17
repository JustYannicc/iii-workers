import { DateTime } from "effect";

export interface Range {
  readonly from: number;
  readonly to: number;
}

export const calendars = (now: number, days: number, zone: string) => {
  const end = DateTime.startOf(
    DateTime.makeZonedUnsafe(now, { timeZone: zone }),
    "day"
  );
  return Array.from({ length: days * 2 }, (_, i) => {
    const before = days * 2 - i;
    return {
      from: DateTime.toEpochMillis(DateTime.subtract(end, { days: before })),
      to: DateTime.toEpochMillis(DateTime.subtract(end, { days: before - 1 })),
    };
  });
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
