import { Schema } from "effect";

import { calendars } from "./calendar.ts";
import type { Range } from "./calendar.ts";
import { quarter, Seal, Turn } from "./contracts.ts";
import type { UsagePeriod, UsageReport } from "./contracts.ts";
import type { Cell } from "./ingest.ts";
import type { Interval } from "./intervals.ts";

export type Days = 1 | 7 | 30 | 90;

const validSeal = Schema.is(Seal);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const validCells = Schema.is(
  Schema.Array(
    Schema.Struct({
      team: Turn.fields.team,
      summary: Schema.Struct({
        requests: count,
        input: Schema.NullOr(count),
        output: Schema.NullOr(count),
      }),
    })
  )
);

// Older seals counted admissions, including retries and denials.
const witnessed = ({ certificate }: Interval) =>
  "witnessVersion" in certificate && certificate.witnessVersion === 1;

const enough = (cells: readonly Cell[]) =>
  cells.reduce((n, c) => n + c.summary.requests, 0) >= 3 &&
  cells.reduce(
    (n, c) => n + (c.summary.input ?? 0) + (c.summary.output ?? 0),
    0
  ) >= 3;

const byName = (a: string, b: string) => (a < b ? -1 : Number(a > b));

const quarterOfThree = (row: Interval) =>
  witnessed(row) && row.certificate.poolSafe && enough(row.cells);

// Only this internal helper accepts a mode. No caller or setting selects it.
const publicationMode = "certified";
export const summedQuarters = (
  quarters: readonly Interval[],
  mode: "certified" | "all" = publicationMode
) => {
  const certified = quarters.filter(quarterOfThree);
  if (mode === "certified") {
    return certified;
  }
  const last = quarters.at(-1);
  if (
    certified.length ||
    (last && witnessed(last) && last.certificate.poolDaySafe === true)
  ) {
    return quarters;
  }
  return [];
};

const teamCells = (quarters: readonly Interval[]) => {
  const certified: Cell[] = [];
  for (const { cells, certificate } of quarters) {
    const teams = new Set(certificate.teams);
    for (const [team, group] of Map.groupBy(cells, (cell) => cell.team)) {
      if (teams.has(team) && enough(group)) {
        certified.push(...group);
      }
    }
  }
  return Map.groupBy(certified, (cell) => cell.team);
};

// Cache reads and writes are already included in input. Never sum them twice.
const published = (cells: readonly Cell[]) => {
  let requests = 0;
  let tokens = 0;
  for (const { summary } of cells) {
    if (summary.input === null || summary.output === null) {
      throw new Error("Incomplete token measurements");
    }
    requests += summary.requests;
    tokens += summary.input + summary.output;
  }
  return { requests, tokens };
};

// A pool minus its visible teams must still contain a certified group.
// Always reserve one by name, even when all teams qualified. Otherwise
// the list itself tells a reader whether someone else was active.
const dayOf = (range: Range, rows: ReadonlyMap<number, Interval>) => {
  const quarters: Interval[] = [];
  for (let bucket = range.from; bucket < range.to; bucket += quarter) {
    const interval = rows.get(bucket);
    if (
      !interval ||
      !validSeal(interval.certificate) ||
      !validCells(interval.cells) ||
      interval.certificate.bucket !== bucket
    ) {
      return { kind: "unavailable" } as const;
    }
    quarters.push(interval);
  }
  const selected = summedQuarters(quarters);
  if (!selected.length) {
    const active = quarters.some((q) => q.cells.length > 0);
    return { kind: active ? "unavailable" : "idle" } as const;
  }
  const cells = selected.flatMap((q) => q.cells);
  if (
    cells.some(
      ({ summary }) => summary.input === null || summary.output === null
    )
  ) {
    return { kind: "unavailable" } as const;
  }
  const teams = teamCells(selected);
  const withheld = [...teams.keys()].toSorted(byName).at(-1);
  if (withheld !== undefined) {
    teams.delete(withheld);
  }
  return { kind: "certified", cells, teams, withheld } as const;
};

// Every window uses the same daily releases. An unsealed day and a
// withheld day make the same contribution, including to the response state.
const period = (
  days: readonly Range[],
  rows: ReadonlyMap<number, Interval>,
  personDays: number,
  breakdown: boolean
): UsagePeriod => {
  const from = days[0]?.from ?? 0;
  const to = days.at(-1)?.to ?? 0;
  const missing: UsagePeriod = {
    from,
    to,
    state: "missing",
    pool: null,
    tokensPerPersonPerDay: null,
    teams: [],
  };
  const pool: Cell[] = [];
  const teams = new Map<string, Cell[]>();
  const held = new Set<string>();
  let certified = false;
  let unavailable = false;
  for (const range of days) {
    const daily = dayOf(range, rows);
    if (daily.kind !== "certified") {
      unavailable ||= daily.kind === "unavailable";
      continue;
    }
    certified = true;
    pool.push(...daily.cells);
    if (daily.withheld !== undefined) {
      held.add(daily.withheld);
    }
    for (const [team, cells] of daily.teams) {
      const prior = teams.get(team);
      if (prior) {
        prior.push(...cells);
      } else {
        teams.set(team, cells);
      }
    }
  }
  if (!certified && unavailable) {
    return missing;
  }
  const figures = published(pool);
  return {
    from,
    to,
    state: "complete",
    pool: figures,
    tokensPerPersonPerDay:
      personDays === 0 ? null : figures.tokens / personDays,
    teams: breakdown
      ? [...teams]
          .filter(([team]) => !held.has(team))
          .toSorted(([x], [y]) => byName(x, y))
          .map(([team, cells]) => ({ team, totals: published(cells) }))
      : [],
  };
};

export const usageWindow = (now: number, days: Days, zone: string) => {
  const ranges = calendars(now, days, zone);
  return {
    ranges,
    from: ranges[0]?.from ?? 0,
    to: ranges.at(-1)?.to ?? 0,
  };
};

export const usageAnswer = (options: {
  readonly window: ReturnType<typeof usageWindow>;
  readonly days: Days;
  readonly zone: string;
  readonly rows: ReadonlyMap<number, Interval>;
  readonly enrollment: readonly (Range & { readonly total: number })[];
  readonly breakdown: boolean;
}): UsageReport => {
  const { window, days, zone, rows, enrollment, breakdown } = options;
  if (enrollment.length !== window.ranges.length) {
    throw new Error("Incomplete enrollment");
  }
  const readPeriod = (start: number) => {
    const ranges = window.ranges.slice(start, start + days);
    // Include every closing headcount, even on days without a release.
    // Otherwise the denominator itself identifies excluded days.
    let personDays = 0;
    for (const [index, range] of ranges.entries()) {
      const closing = enrollment[start + index];
      if (
        !closing ||
        closing.from !== range.from ||
        closing.to !== range.to ||
        !Number.isSafeInteger(closing.total) ||
        closing.total < 0
      ) {
        throw new Error("Incomplete enrollment");
      }
      personDays += closing.total;
    }
    if (!Number.isSafeInteger(personDays)) {
      throw new TypeError("Invalid enrollment");
    }
    return period(ranges, rows, personDays, breakdown);
  };
  const previous = readPeriod(0);
  const current = readPeriod(days);
  return {
    current,
    previous,
    zone,
    unequalExposure: current.to - current.from !== previous.to - previous.from,
  };
};
