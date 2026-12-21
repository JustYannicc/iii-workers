import { Schema } from "effect";

import { calendars } from "./calendar.ts";
import type { Range } from "./calendar.ts";
import { quarter, Seal, Turn } from "./contracts.ts";
import type { UsagePeriod, UsageReport } from "./contracts.ts";
import type { Cell } from "./ingest.ts";
import type { Interval } from "./intervals.ts";
import {
  flushAndSealBudgetMs,
  maxTeamRequestMs,
  settlementBudgetMs,
} from "./request-lifetime.ts";

const releaseDelayMs =
  maxTeamRequestMs + settlementBudgetMs + flushAndSealBudgetMs;

export type Days = 1 | 7 | 30 | 90;

const validSeal = Schema.is(Seal);
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const validCells = Schema.is(
  Schema.Array(
    Schema.Struct({
      team: Turn.fields.team,
      measuredTokens: Schema.optionalKey(count),
      summary: Schema.Struct({
        requests: count,
        input: Schema.NullOr(count),
        output: Schema.NullOr(count),
      }),
    })
  )
);

type MeasuredCell = Cell & { readonly measuredTokens: number };
interface MeasuredQuarter {
  readonly certificate: Interval["certificate"];
  readonly cells: readonly MeasuredCell[];
}

// Never infer a legacy sum from nullable counters. That would include a
// quarter only when every attempt in it happened to be measured.
const measured = (row: Interval): row is MeasuredQuarter =>
  row.cells.every((cell) => cell.measuredTokens !== undefined);

// Older seals counted admissions, including retries and denials.
const witnessed = ({ certificate }: Interval) =>
  "witnessVersion" in certificate && certificate.witnessVersion === 1;

const enough = (cells: readonly MeasuredCell[]) =>
  cells.reduce((n, c) => n + c.summary.requests, 0) >= 3 &&
  cells.reduce((n, c) => n + c.measuredTokens, 0) >= 3;

const byName = (a: string, b: string) => (a < b ? -1 : Number(a > b));

const quarterOfThree = (row: MeasuredQuarter) =>
  witnessed(row) && row.certificate.poolSafe && enough(row.cells);

// Only this internal helper accepts a mode. No caller or setting selects it.
const publicationMode = "certified";
export const summedQuarters = (
  quarters: readonly Interval[],
  mode: "certified" | "all" = publicationMode
) => {
  const current = quarters.filter(measured);
  const certified = current.filter(quarterOfThree);
  if (mode === "certified") {
    return certified;
  }
  const last = quarters.at(-1);
  if (
    certified.length ||
    (last && witnessed(last) && last.certificate.poolDaySafe === true)
  ) {
    return current;
  }
  return [];
};

const teamCells = (quarters: readonly MeasuredQuarter[]) => {
  const certified: MeasuredCell[] = [];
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

const published = (cells: readonly MeasuredCell[]) => ({
  tokens: cells.reduce((sum, cell) => sum + cell.measuredTokens, 0),
});

interface Coverage {
  readonly rows: ReadonlyMap<number, Interval>;
  readonly lost?: ReadonlySet<number>;
}

// A pool minus its visible teams must still contain a certified group.
// Always reserve one by name, even when all teams qualified. Otherwise
// the list itself tells a reader whether someone else was active.
const dayOf = (range: Range, { rows, lost }: Coverage) => {
  const quarters: Interval[] = [];
  for (let bucket = range.from; bucket < range.to; bucket += quarter) {
    const interval = rows.get(bucket);
    if (lost?.has(bucket) === true) {
      if (interval) {
        return { kind: "unavailable" } as const;
      }
      continue;
    }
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
  const selected = summedQuarters(quarters, "certified");
  if (!selected.length) {
    // Activity outside certified quarters must never change the state.
    return { kind: "uncertified" } as const;
  }
  const cells = selected.flatMap((q) => q.cells);
  const teams = teamCells(selected);
  const withheld = [...teams.keys()].toSorted(byName).at(-1);
  if (withheld !== undefined) {
    teams.delete(withheld);
  }
  return { kind: "certified", cells, teams, withheld } as const;
};

// Every window uses the same daily releases.
const period = (
  days: readonly Range[],
  coverage: Coverage,
  enrollment: { personDays: number; unobserved: number },
  breakdown: boolean,
  releasedTo: number
): UsagePeriod => {
  const from = days[0]?.from ?? 0;
  const to = days.at(-1)?.to ?? 0;
  const { personDays, unobserved } = enrollment;
  const prefix =
    unobserved > 0
      ? {
          enrollment:
            unobserved === days.length
              ? ("unobserved" as const)
              : ("partial" as const),
        }
      : {};
  const missing: UsagePeriod = {
    ...prefix,
    from,
    to,
    state: "missing",
    pool: null,
    tokensPerPersonPerDay: null,
    teams: [],
  };
  const pool: MeasuredCell[] = [];
  const teams = new Map<string, MeasuredCell[]>();
  const held = new Set<string>();
  let certified = false;
  let unavailable = false;
  for (const [index, range] of days.entries()) {
    if (index < unobserved || range.to > releasedTo) {
      unavailable = true;
      continue;
    }
    const daily = dayOf(range, coverage);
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
    ...prefix,
    from,
    to,
    state: "complete",
    pool: figures,
    tokensPerPersonPerDay:
      unobserved > 0 || personDays === 0 ? null : figures.tokens / personDays,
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
  // Use the same clock reading for both periods. Keep enrollment windows
  // intact even when the newest day is too early to read.
  const from = ranges[0]?.from ?? 0;
  const releasedTo =
    ranges.findLast((range) => range.to + releaseDelayMs <= now)?.to ?? from;
  return {
    ranges,
    from,
    releasedTo,
    to: ranges.at(-1)?.to ?? 0,
  };
};

export const usageAnswer = (
  options: Coverage & {
    readonly window: ReturnType<typeof usageWindow>;
    readonly days: Days;
    readonly zone: string;
    readonly enrollment: readonly (Range & { readonly total: number | null })[];
    readonly breakdown: boolean;
  }
): UsageReport => {
  const { window, days, zone, enrollment, breakdown } = options;
  if (enrollment.length !== window.ranges.length) {
    throw new Error("Incomplete enrollment");
  }
  let observed = false;
  const readPeriod = (start: number) => {
    const ranges = window.ranges.slice(start, start + days);
    // Include every closing headcount, even on days without a release.
    // Otherwise the denominator itself identifies excluded days.
    let personDays = 0;
    let unobserved = 0;
    for (const [index, range] of ranges.entries()) {
      const closing = enrollment[start + index];
      if (!closing || closing.from !== range.from || closing.to !== range.to) {
        throw new Error("Incomplete enrollment");
      }
      if (closing.total === null && !observed) {
        unobserved += 1;
        continue;
      }
      if (
        closing.total === null ||
        !Number.isSafeInteger(closing.total) ||
        closing.total < 0
      ) {
        throw new Error("Incomplete enrollment");
      }
      observed = true;
      personDays += closing.total;
    }
    if (!Number.isSafeInteger(personDays)) {
      throw new TypeError("Invalid enrollment");
    }
    return period(
      ranges,
      options,
      { personDays, unobserved },
      breakdown,
      window.releasedTo
    );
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
