import { Schema } from "effect";

const day = 86_400_000;
const week = 7 * day;
const retention = 181 * day;
const release = Schema.Struct({
  week: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  recordedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});

export const toolWeeks = Schema.Struct({
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  rows: Schema.Array(release),
});
type Releases = typeof toolWeeks.Type;

const start = (monday: string) => Date.parse(`${monday}T00:00:00Z`);

// Unpublished weeks have no row. The first tracked quarter can be midweek.
export const validWeeks = (
  releases: Releases | undefined,
  coverage: { readonly firstBucket: number; readonly toolWeeks?: true },
  fence: number
) => {
  if (!releases || !coverage.toolWeeks) {
    return !releases && !coverage.toolWeeks;
  }
  return (
    releases.count === releases.rows.length &&
    releases.rows.every((row, i) => {
      const previous = releases.rows[i - 1];
      const from = start(row.week);
      const date = new Date(from);
      const end = from + week;
      return (
        (!previous || previous.week < row.week) &&
        date.getUTCDay() === 1 &&
        date.toISOString().slice(0, 10) === row.week &&
        end > coverage.firstBucket &&
        end <= row.recordedAt &&
        row.recordedAt <= fence
      );
    })
  );
};

export const weekReasons = [
  "week_missing",
  "week_changed",
  "week_extra",
] as const;

export const compareWeeks = (
  expected: Releases,
  actual: Releases,
  now: number
) => {
  const issues = new Set<(typeof weekReasons)[number] | "expired_missing">();
  const remaining = new Map(actual.rows.map((row) => [row.week, row]));
  for (const row of expected.rows) {
    const found = remaining.get(row.week);
    if (!found) {
      const expired = start(row.week) + week + retention < now;
      issues.add(expired ? "expired_missing" : "week_missing");
    } else if (
      found.digest !== row.digest ||
      found.recordedAt !== row.recordedAt
    ) {
      issues.add("week_changed");
    }
    remaining.delete(row.week);
  }
  if (remaining.size > 0) {
    issues.add("week_extra");
  }
  return issues;
};
