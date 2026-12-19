import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { empty, merge, totals } from "./aggregate.ts";
import { calendars, personDays } from "./calendar.ts";
import type { Enrollment, Range } from "./calendar.ts";
import { quarter } from "./contracts.ts";
import type { Seal } from "./contracts.ts";
import { day, LedgerError, restricted } from "./ingest.ts";
import type { Cell } from "./ingest.ts";
import { weeklyPeaks } from "./peaks.ts";
import type { PeakHistory } from "./peaks.ts";
import type { Period, Report } from "./report.ts";

export type { PeakHistory } from "./peaks.ts";

export interface Interval {
  readonly certificate: Seal;
  readonly cells: readonly Cell[];
}

const read = ({ from, to }: Range) =>
  Effect.gen(function* readIntervals() {
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from % quarter !== 0 ||
      to % quarter !== 0 ||
      to <= from
    ) {
      return yield* new LedgerError({ reason: "invalid" });
    }
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<Interval>`SELECT certificate,cells FROM ledger_intervals
    WHERE bucket>=${from} AND bucket<${to} ORDER BY bucket`;
  });

const combined = (cells: readonly Cell[]) => {
  const summary = empty();
  for (const cell of cells) {
    merge(summary, cell.summary);
  }
  return totals(summary);
};

// A day is the smallest atom shared by overlapping calendar reports. A witness
// for a subset proves its superset, never its siblings or its complements.
const disclosure = (rows: readonly Interval[]) => {
  const active = new Set<string>();
  const certified = new Set<string>();
  const segments = new Set<string>();
  const safeSegments = new Set<string>();
  let pool = false;
  for (const { certificate, cells } of rows) {
    if (
      certificate.poolSafe &&
      cells.reduce((n, c) => n + c.summary.attempts, 0) >= 3
    ) {
      pool = true;
    }
    for (const [team, members] of Map.groupBy(cells, (c) => c.team)) {
      active.add(team);
      if (
        certificate.teams.includes(team) &&
        members.reduce((n, c) => n + c.summary.attempts, 0) >= 3
      ) {
        certified.add(team);
      }
    }
    const certifiedCells = new Set(
      certificate.cells?.map(({ team, provider, model }) =>
        JSON.stringify([team, provider, model])
      )
    );
    for (const cell of cells) {
      const key = JSON.stringify([cell.team, cell.provider, cell.model]);
      segments.add(key);
      if (
        certificate.segments === true &&
        certifiedCells.has(key) &&
        cell.summary.attempts >= 3
      ) {
        safeSegments.add(key);
      }
    }
  }
  return {
    pool: !active.size || pool,
    teams: active.size === certified.size,
    models: segments.size === safeSegments.size,
  };
};

const modelGroups = (cells: readonly Cell[]) => {
  const groups = Map.groupBy(cells, (c) =>
    JSON.stringify([c.provider, c.model])
  );
  return [...groups.values()].flatMap((group) => {
    const [first] = group;
    return first
      ? [
          {
            provider: first.provider,
            model: first.model,
            totals: combined(group),
          },
        ]
      : [];
  });
};

export const period = (
  days: readonly Range[],
  rows: ReadonlyMap<number, Interval>,
  enrollment: Enrollment | null,
  breakdown: boolean
): Period => {
  const from = days[0]?.from ?? 0;
  const to = days.at(-1)?.to ?? 0;
  const withheld = {
    from,
    to,
    pool: null,
    personDays: null,
    teams: [],
    models: [],
  };
  let pool = true;
  let teams = breakdown;
  let models = breakdown;
  const cells: Cell[] = [];
  for (const range of days) {
    const daily: Interval[] = [];
    for (let bucket = range.from; bucket < range.to; bucket += quarter) {
      const interval = rows.get(bucket);
      if (!interval) {
        return { ...withheld, state: "missing" };
      }
      daily.push(interval);
      cells.push(...interval.cells);
    }
    const allowed = disclosure(daily);
    pool &&= allowed.pool;
    teams &&= allowed.teams;
    models &&= allowed.models;
  }
  if (!pool) {
    return { ...withheld, state: "suppressed" };
  }
  const grouped = Map.groupBy(cells, (c) => c.team);
  return {
    from,
    to,
    state: "complete",
    pool: combined(cells),
    personDays: personDays(days, enrollment, new Set(grouped.keys())),
    teams: teams
      ? [...grouped].map(([team, group]) => ({ team, totals: combined(group) }))
      : [],
    models: teams && models ? modelGroups(cells) : [],
  };
};

type EnrollmentRead = (
  range: Range
) => Effect.Effect<Enrollment, unknown, SqlClient.SqlClient>;

const suppressedDay = (to: number): Period => ({
  from: to - day,
  to,
  state: "suppressed",
  teams: [],
  models: [],
  pool: null,
  personDays: null,
});

// Startup policy belongs to the trusted process. A page cannot choose its own audience.
const compare = (
  days: 1 | 7 | 30 | 90,
  enrollment: EnrollmentRead,
  history?: PeakHistory
): Effect.Effect<Report, LedgerError, SqlClient.SqlClient> =>
  Effect.gen(function* usageReport() {
    const zone = process.env.LEDGER_ZONE ?? "UTC";
    const breakdown = process.env.LEDGER_BREAKDOWN === "enabled";
    const now = yield* Clock.currentTimeMillis;
    const ranges = yield* Effect.try({
      try: () => calendars(now, days, zone),
      catch: () => new LedgerError({ reason: "invalid" }),
    });
    const range = { from: ranges[0]?.from ?? 0, to: ranges.at(-1)?.to ?? 0 };
    // Fixed 24-hour windows across a clock change could expose a single hour
    // by subtraction from a calendar report. Release only whole local days.
    if (days === 1 && ranges.some((r) => r.to - r.from !== day)) {
      return {
        zone,
        unequalExposure: true,
        previous: suppressedDay(range.to - day),
        current: suppressedDay(range.to),
      };
    }
    const rows = new Map(
      (yield* read(range)).map((r) => [r.certificate.bucket, r])
    );
    const membership = yield* enrollment(range).pipe(
      Effect.orElseSucceed(() => null)
    );
    const previous = period(ranges.slice(0, days), rows, membership, breakdown);
    const current = period(ranges.slice(days), rows, membership, breakdown);
    const result = {
      current,
      previous,
      zone,
      unequalExposure:
        current.to - current.from !== previous.to - previous.from,
    };
    if (
      !history ||
      days !== 7 ||
      result.unequalExposure ||
      previous.state !== "complete" ||
      current.state !== "complete"
    ) {
      return result;
    }
    const peaks = yield* weeklyPeaks(rows, ranges, history, zone, now);
    return peaks ? { ...result, weeklyPeakRequests: peaks } : result;
  }).pipe(restricted);

export const report = (
  { days }: { readonly days: 7 | 30 | 90 },
  enrollment: EnrollmentRead,
  history?: PeakHistory
) =>
  [7, 30, 90].includes(days)
    ? compare(days, enrollment, history)
    : Effect.fail(new LedgerError({ reason: "invalid" }));

export const performance = (enrollment: EnrollmentRead) =>
  compare(1, enrollment);

// Never pass operational data through a user-facing handler or attach it to a digest.
export const operations = (range: Range) =>
  Effect.gen(function* operationalCounts() {
    const rows = yield* read(range);
    return rows.flatMap(({ cells, certificate: { bucket } }) => {
      if (!cells.length) {
        return [
          {
            bucket,
            provider: "",
            requests: 0,
            failures: 0,
            blocked: 0,
            throttles: 0,
          },
        ];
      }
      return [...Map.groupBy(cells, (c) => c.provider)].map(
        ([provider, group]) => {
          const { requests, failures, blocked, throttles } = combined(group);
          return { bucket, provider, requests, failures, blocked, throttles };
        }
      );
    });
  }).pipe(restricted);
