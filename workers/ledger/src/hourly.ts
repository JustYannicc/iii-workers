import { DateTime } from "effect";

import { empty, merge, totals } from "./aggregate.ts";
import { calendars } from "./calendar.ts";
import type { Range } from "./calendar.ts";
import { bucketTime, quarter } from "./contracts.ts";
import type { Interval } from "./queries.ts";

const hour = 4 * quarter;
export type Row = Interval & { readonly bucket: number };

// Check the storage key against the seal. Never choose between duplicate rows.
const index = (rows: readonly Row[]) => {
  const result = new Map<number, Interval | null>();
  for (const row of rows) {
    const bucket = bucketTime(row.bucket);
    const valid =
      row.bucket === bucket &&
      row.certificate.bucket === bucket &&
      !result.has(bucket);
    result.set(bucket, valid ? row : null);
  }
  return result;
};

const usage = (from: number, rows: ReadonlyMap<number, Interval | null>) => {
  const sum = empty();
  for (let at = from; at < from + hour; at += quarter) {
    const row = rows.get(at);
    if (!row) {
      return null;
    }
    for (const cell of row.cells) {
      merge(sum, cell.summary);
    }
  }
  const measured = totals(sum);
  const { input, cacheRead, cacheWrite } = measured;
  const freshInput =
    input === null || cacheRead === null || cacheWrite === null
      ? null
      : input - cacheRead - cacheWrite;
  return { ...measured, freshInput };
};

// Count local quarters so a repeated hour cannot stand in for a skipped one.
const unmatched = (days: readonly Range[], zone: string) => {
  const clocks = days.map(({ from, to }) => {
    const counts = new Map<number, number>();
    for (let at = from; at < to; at += quarter) {
      const local = DateTime.makeZonedUnsafe(at, { timeZone: zone });
      const label = DateTime.toParts(local).hour;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return counts;
  });
  return Array.from({ length: 24 }, (_, h) => h).filter((h) =>
    clocks.some((counts) => counts.get(h) !== 4)
  );
};

// Internal arithmetic only. Counts and charges include measured retries.
// A complete hour provides neither availability evidence nor permission to share it.
export const hourlyUsage = (
  now: number,
  zone: string,
  rows: readonly Row[]
) => {
  const days = calendars(now, 1, zone);
  const irregular = days.filter(
    ({ from, to }) => to - from !== 24 * hour || from % quarter !== 0
  );
  const unmatchedHours = unmatched(irregular, zone);
  const unequalExposure = irregular.length > 0;
  if (unequalExposure) {
    return { unequalExposure, unmatchedHours, hours: [] };
  }
  const intervals = index(rows);
  const hours = days.flatMap((day) =>
    Array.from({ length: 24 }, (_, h) => {
      const from = day.from + h * hour;
      return { from, to: from + hour, usage: usage(from, intervals) };
    })
  );
  return { unequalExposure, unmatchedHours, hours };
};
