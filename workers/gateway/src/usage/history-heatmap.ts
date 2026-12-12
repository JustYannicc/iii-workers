import type { DatabaseSync } from "node:sqlite";

import type { UsageSummaryHeatmap } from "../history-contract.ts";
import {
  usageDay,
  usageHour,
  usageHourStart,
  usageWeekday,
} from "./calendar.ts";
import {
  covers,
  iso,
  readHourlies,
  readWallHourlies,
} from "./history-queries.ts";
import type { Interval } from "./history-queries.ts";
import { HOUR_MS } from "./manager-history.ts";
import { tokenSum } from "./summary-buckets.ts";

interface Count {
  requests: number;
  known: number;
  total: bigint;
}
const zero = (): Count => ({ requests: 0, known: 0, total: 0n });

export const heatmap = (
  db: DatabaseSync,
  source: string,
  range: Interval,
  coverage: readonly Interval[],
  timeZone: string
): UsageSummaryHeatmap => {
  const fullHours: number[] = [];
  for (let at = range.from; at < range.to;) {
    const start = usageHourStart(at, timeZone);
    const end = start + HOUR_MS;
    if (
      at === start &&
      end <= range.to &&
      usageHourStart(end - 1, timeZone) === start &&
      covers(coverage, start, end)
    ) {
      fullHours.push(start);
    }
    at = end;
  }
  const span = {
    from: fullHours[0] ?? 0,
    to: (fullHours.at(-1) ?? 0) + HOUR_MS,
  };
  const aligned = fullHours.every((hour) => hour % HOUR_MS === 0);
  const readHours = aligned ? readHourlies : readWallHourlies;
  const hours =
    fullHours.length === 0 ? [] : readHours(db, source, span, timeZone);
  const byHour = Map.groupBy(hours, ({ hour }) => Number(hour));
  const samples = new Map<number, number>();
  const covered = new Set(fullHours);
  const providers = new Set(
    hours
      .filter((row) => covered.has(Number(row.hour)))
      .map((row) => row.lab)
      .filter(Boolean)
  );
  const counts = new Map<string | null, Map<number, Count>>([
    [null, new Map()],
    ...Array.from(providers, (lab): [string, Map<number, Count>] => [
      lab,
      new Map<number, Count>(),
    ]),
  ]);
  for (const hour of fullHours) {
    const slot =
      usageWeekday(usageDay(hour, timeZone)) * 24 + usageHour(hour, timeZone);
    samples.set(slot, (samples.get(slot) ?? 0) + 1);
    for (const row of byHour.get(hour) ?? []) {
      for (const provider of row.lab === "" ? [null] : [null, row.lab]) {
        const slots = counts.get(provider);
        const cell = slots?.get(slot) ?? zero();
        cell.requests += Number(row.requests);
        cell.known += Number(row.known);
        cell.total += row.total;
        slots?.set(slot, cell);
      }
    }
  }
  return {
    from: iso(range.from),
    to: iso(range.to),
    basis: "recorded-usage",
    status: samples.size === 0 ? "unavailable" : "available",
    cells: [...counts].flatMap(([provider, slots]) =>
      [...samples].map(([slot, sampleHours]) => {
        const cell = slots.get(slot) ?? zero();
        return {
          provider,
          weekday: Math.floor(slot / 24),
          hour: slot % 24,
          requests: cell.requests,
          sampleHours,
          tokens:
            cell.requests === 0
              ? { sum: "0", known: 0, missing: 0 }
              : tokenSum(cell.total, cell.known, cell.requests),
        };
      })
    ),
  };
};
