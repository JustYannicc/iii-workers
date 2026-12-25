import { resetLead } from "pool-routing/claude-windows";

import { includesProvider, withResets } from "./capture-format.ts";
import type { Reading, WindowReading } from "./readings.ts";

const provider = "codex";
const lead = resetLead({ billing: "quota", provider });

// Where a date lies between the ends of joined periods, relative to the first
// date of that limit.
const offsetFrom = (first: number, resetAt: number, period: number) => {
  const apart = (resetAt - first) % period;
  if (apart > period / 2) {
    return apart - period;
  }
  return apart < -period / 2 ? apart + period : apart;
};

interface Dates {
  readonly first: number;
  readonly period: number;
  earliest: number;
  latest: number;
  /** The earliest offset at which no reading is further away than one period. */
  proven: number;
}

const follow = (dates: Map<string, Dates>, w: WindowReading) => {
  const { bucket, observedAt, periodMs, resetAt } = w;
  if (w.cadence !== "fixed" || resetAt === null || periodMs === null) {
    return;
  }
  const own = dates.get(bucket) ?? {
    earliest: 0,
    first: resetAt,
    latest: 0,
    period: periodMs,
    proven: Infinity,
  };
  dates.set(bucket, own);
  const offset = offsetFrom(own.first, resetAt, own.period);
  own.earliest = Math.min(own.earliest, offset);
  own.latest = Math.max(own.latest, offset);
  const late = resetAt - observedAt - periodMs;
  if (late > 0 && late <= lead) {
    own.proven = Math.min(own.proven, offset - late);
  }
};

/** Codex always dates its limits, and planning needs each period to end where
 * the next one starts. A provider that dates some of them up to a minute late
 * breaks that. Give all dates of a limit the earliest place that its readings
 * show, for the plan only. A limit dated punctually keeps every date, and so
 * does one whose dates lie further apart. */
export const punctualCodex = (
  history: readonly Reading[]
): readonly Reading[] => {
  const dates = new Map<string, Dates>();
  for (const row of history) {
    if (includesProvider(row, provider)) {
      for (const { provider: name, billing, windows } of row.routes) {
        if (name === provider && billing === "quota") {
          for (const w of windows) {
            follow(dates, w);
          }
        }
      }
    }
  }
  const places = new Map<string, Dates & { place: number }>();
  for (const [bucket, own] of dates) {
    const place = Math.min(own.earliest, own.proven);
    if (own.latest > place && own.latest - place <= lead) {
      places.set(bucket, { ...own, place });
    }
  }
  if (places.size === 0) {
    return history;
  }
  const dated = (bucket: string, resetAt: number) => {
    const own = places.get(bucket);
    return own === undefined
      ? resetAt
      : resetAt - offsetFrom(own.first, resetAt, own.period) + own.place;
  };
  return history.map((row) =>
    includesProvider(row, provider) ? withResets(row, provider, dated) : row
  );
};
