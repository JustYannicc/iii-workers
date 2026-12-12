import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import type { UsageRange } from "../history-contract.ts";
import {
  addUsageDays,
  usageDay,
  usageDayStart,
  usageHourStart,
} from "./calendar.ts";
import { PRIVATE_HISTORY_NAME_PREFIX } from "./history-ids.ts";
import { quantities, uncached } from "./history-schema.ts";
import { historyFailure, HOUR_MS } from "./manager-history.ts";

export const DAY_MS = 24 * HOUR_MS;
export const iso = (at: number) => new Date(at).toISOString();
export interface Interval {
  readonly from: number;
  readonly to: number;
}

export const parseRange = (request: UsageRange): Interval => {
  const from = Date.parse(request.from);
  const to = Date.parse(request.to);
  const offset = /T.*(?:Z|[+-]\d{2}:\d{2})$/iu;
  if (
    !offset.test(request.from) ||
    !offset.test(request.to) ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from < 1 ||
    from >= to ||
    to - from > 400 * DAY_MS + HOUR_MS
  ) {
    throw historyFailure(
      "Use an increasing ISO timestamp range with offsets of at most 400 days."
    );
  }
  return { from, to };
};

export const covers = (
  coverage: readonly Interval[],
  from: number,
  to: number
) => coverage.some((span) => span.from <= from && to <= span.to);

export const rangeDays = function* rangeDays(
  range: Interval,
  timeZone: string
) {
  if (range.from >= range.to) {
    return;
  }
  const last = usageDay(range.to - 1, timeZone);
  for (
    let day = usageDay(range.from, timeZone);
    day <= last;
    day = addUsageDays(day, 1)
  ) {
    yield day;
  }
};

const DailyRow = Schema.Struct({
  day: Schema.String,
  lab: Schema.String,
  model: Schema.String,
  account: Schema.String,
  // SQL returns exact integer sums; declare these explicitly for typed access below.
  requests: Schema.BigInt,
  failed: Schema.BigInt,
  limited: Schema.BigInt,
  known: Schema.BigInt,
  input: Schema.BigInt,
  output: Schema.BigInt,
  cache_read: Schema.BigInt,
  cache_write: Schema.BigInt,
  reasoning: Schema.BigInt,
  total: Schema.BigInt,
  uncached: Schema.BigInt,
});
export type DailyReading = typeof DailyRow.Type;
const decodeDaily = Schema.decodeUnknownSync(Schema.Array(DailyRow));
const decodePairs = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      lab: Schema.String,
      account: Schema.String,
    })
  )
);
const decodeHourlies = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      hour: Schema.BigInt,
      lab: Schema.String,
      requests: Schema.BigInt,
      known: Schema.BigInt,
      total: Schema.BigInt,
    })
  )
);
const decodeFailures = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      status: Schema.NullOr(Schema.Int),
      count: Schema.Int,
    })
  )
);

type Pair = readonly [lab: string, account: string];

const bits = (
  range: Interval,
  unitStart: (at: number) => number,
  nextUnit: (at: number) => number
) => {
  const start = unitStart(range.from);
  const first = start === range.from ? start : nextUnit(start);
  const last = unitStart(range.to);
  return first <= last ? { first, last } : { first: range.to, last: range.to };
};

const timeRange = "source = ? AND at >= ? AND at < ?";
const accountOrder = "(lab, account)";
// Hide private hashes before grouping and paginating, so the same unknown name has one row.
const visibleName = (column: "lab" | "model") =>
  `CASE WHEN ${column} GLOB '${PRIVATE_HISTORY_NAME_PREFIX}*' THEN '' ELSE ${column} END AS ${column}`;

const dailyParts = (source: string, range: Interval, timeZone: string) => {
  const { first, last } = bits(
    range,
    (at) => usageDayStart(usageDay(at, timeZone), timeZone),
    (at) => usageDayStart(addUsageDays(usageDay(at, timeZone), 1), timeZone)
  );
  const raw = `SELECT day, lab, model, account, 1 AS requests, failed, status IS 429 AS limited,
    known, input, output, cache_read, cache_write, reasoning, total, ${uncached("")} AS uncached FROM events WHERE ${timeRange}`;
  return {
    sql: `SELECT day, ${visibleName("lab")}, ${visibleName("model")}, account, ${quantities.join(", ")}
      FROM (
        SELECT day, lab, model, account, ${quantities.join(", ")} FROM days
          WHERE source = ? AND day >= ? AND day < ?
        UNION ALL ${raw}
        UNION ALL ${raw}
      )`,
    args: [
      source,
      usageDay(first, timeZone),
      usageDay(last, timeZone),
      source,
      range.from,
      first,
      source,
      last,
      range.to,
    ],
  };
};

const sums = (keys: readonly string[]) =>
  keys.map((key) => `sum(${key}) AS ${key}`).join(", ");

export const readAccountPairs = (
  db: DatabaseSync,
  source: string,
  range: Interval,
  timeZone: string,
  after: Pair | null,
  limit: number
) => {
  const parts = dailyParts(source, range, timeZone);
  return decodePairs(
    db
      .prepare(`
    SELECT DISTINCT lab, account FROM (${parts.sql}) WHERE (? OR ${accountOrder} > (?, ?))
    ORDER BY lab, account LIMIT ?
  `)
      .all(...parts.args, Number(after === null), ...(after ?? ["", ""]), limit)
  );
};

export const readDaily = (
  db: DatabaseSync,
  source: string,
  range: Interval,
  timeZone: string,
  accounts?: { after: Pair | null; through: Pair }
) => {
  const parts = dailyParts(source, range, timeZone);
  const where =
    accounts === undefined
      ? ""
      : `WHERE (? OR ${accountOrder} > (?, ?)) AND ${accountOrder} <= (?, ?)`;
  const account = accounts === undefined ? "'' AS account" : "account";
  const groupBy =
    accounts === undefined ? "day, lab, model" : "day, lab, account, model";
  const statement = db.prepare(`
    SELECT day, lab, model, ${account}, ${sums(quantities)}
    FROM (${parts.sql}) ${where} GROUP BY ${groupBy} ORDER BY ${groupBy}
  `);
  statement.setReadBigInts(true);
  return decodeDaily(
    statement.all(
      ...parts.args,
      ...(accounts === undefined
        ? []
        : [
            Number(accounts.after === null),
            ...(accounts.after ?? ["", ""]),
            ...accounts.through,
          ])
    )
  );
};

const hourStart = (at: number) => Math.floor(at / HOUR_MS) * HOUR_MS;

export const readHourlies = (
  db: DatabaseSync,
  source: string,
  range: Interval
) => {
  const { first, last } = bits(range, hourStart, (at) => at + HOUR_MS);
  const lab = visibleName("lab");
  const raw = `SELECT hour, ${lab}, 1 AS requests, known, total FROM events WHERE ${timeRange}`;
  const statement = db.prepare(`
    SELECT hour, lab, ${sums(["requests", "known", "total"])} FROM (
      SELECT hour, ${lab}, requests, known, total FROM hours WHERE source = ? AND hour >= ? AND hour < ?
      UNION ALL ${raw}
      UNION ALL ${raw}
    ) GROUP BY hour, lab ORDER BY hour, lab
  `);
  statement.setReadBigInts(true);
  return decodeHourlies(
    statement.all(
      source,
      first,
      last,
      source,
      range.from,
      first,
      source,
      last,
      range.to
    )
  );
};

/** For zones with a fractional offset, a wall-clock hour can straddle UTC rollups. */
export const readWallHourlies = (
  db: DatabaseSync,
  source: string,
  range: Interval,
  timeZone: string
) => {
  db.function("gateway_usage_hour", (at) =>
    BigInt(usageHourStart(Number(at), timeZone))
  );
  const statement = db.prepare(`
    SELECT gateway_usage_hour(at) AS bucket, ${visibleName("lab")}, count(*) AS requests,
      sum(known) AS known, sum(total) AS total
    FROM events WHERE ${timeRange} GROUP BY bucket, lab ORDER BY bucket, lab
  `);
  statement.setReadBigInts(true);
  return decodeHourlies(
    statement
      .all(source, range.from, range.to)
      .map(({ bucket, ...row }) => ({ ...row, hour: bucket }))
  );
};

export const readFailures = (
  db: DatabaseSync,
  source: string,
  range: Interval
) => {
  const requests = Schema.decodeUnknownSync(Schema.Int)(
    db
      .prepare(`SELECT count(*) AS n FROM events WHERE ${timeRange}`)
      .get(source, range.from, range.to)?.n
  );
  const failures = decodeFailures(
    db
      .prepare(`
    SELECT status, count(*) AS count FROM events WHERE ${timeRange} AND failed = 1 GROUP BY status ORDER BY status
  `)
      .all(source, range.from, range.to)
  );
  return {
    requests,
    failures,
    failed: failures.reduce((n, failure) => n + failure.count, 0),
  };
};
