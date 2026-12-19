import { isDeepStrictEqual } from "node:util";

import { Cause, Clock, Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { calendars } from "./calendar.ts";
import type { Range } from "./calendar.ts";
import { quarter } from "./contracts.ts";
import { day } from "./ingest.ts";
import { eligibleDay, maximum } from "./peak-counts.ts";
import type { SealedInterval } from "./peak-counts.ts";
import type { Interval } from "./queries.ts";

const weekDays = 7;
const length = 2 * weekDays;
const buckets = length * 24 * 4;

const clearance = Schema.Struct({
  pool: Schema.NonEmptyString,
  owner: Schema.NonEmptyString,
  generation: Schema.Int.check(Schema.isGreaterThan(0)),
  zone: Schema.NonEmptyString,
  clearedAt: Schema.Int,
  expiresAt: Schema.Int,
  seals: Schema.Array(
    Schema.Struct({
      bucket: Schema.Int,
      digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    })
  ).check(Schema.isMinLength(buckets), Schema.isMaxLength(buckets)),
});

// A server dependency. Read independent, write-once commitments for both weeks
// under current clearance. The reader never gets candidate data to approve.
export interface PeakHistory {
  readonly writer: Generation;
  readonly read: (
    signal: AbortSignal
  ) => Promise<typeof clearance.Type | undefined>;
}

const strict = { onExcessProperty: "error" } as const;
const decode = Schema.decodeUnknownOption(clearance, strict);

// The most recent Thursday midnight is at most six complete local days back.
export const completeWeeks = (now: number, zone: string) => {
  const days = calendars(now, 10, zone);
  const weekday = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    timeZone: zone,
  });
  const end =
    days.findLastIndex((range) => weekday.format(range.to) === "Thu") + 1;
  const weeks = days.slice(end - length, end);
  if (
    weeks.length !== length ||
    weeks.some(({ from, to }) => from % quarter !== 0 || to - from !== day)
  ) {
    return;
  }
  return weeks;
};

const matches = (
  first: number,
  seals: (typeof clearance.Type)["seals"],
  rows: ReadonlyMap<number, SealedInterval>
) => {
  for (const [i, pin] of seals.entries()) {
    const bucket = first + i * quarter;
    const row = rows.get(bucket);
    if (
      pin.bucket !== bucket ||
      !row ||
      row.bucket !== bucket ||
      row.digest !== pin.digest
    ) {
      return false;
    }
  }
  return true;
};

export const verifiedPair = (
  rows: ReadonlyMap<number, SealedInterval>,
  writer: Generation,
  zone: string,
  now: number,
  value: typeof clearance.Type | undefined
) => {
  const weeks = completeWeeks(now, zone);
  if (!weeks) {
    return;
  }
  const evidence = decode(value);
  const end = weeks.at(-1)?.to;
  const first = weeks[0]?.from;
  if (Option.isNone(evidence) || first === undefined || end === undefined) {
    return;
  }
  const { pool, owner, generation, clearedAt, expiresAt, seals } =
    evidence.value;
  if (
    pool !== writer.pool ||
    owner !== writer.owner ||
    generation !== writer.generation ||
    zone !== evidence.value.zone ||
    clearedAt < end ||
    clearedAt > now ||
    now >= expiresAt
  ) {
    return;
  }
  if (!matches(first, seals, rows)) {
    return;
  }
  const previous = maximum(weeks.slice(0, weekDays), rows);
  const current = maximum(weeks.slice(weekDays), rows);
  return previous !== undefined && current !== undefined
    ? { previous, current }
    : undefined;
};

// Read the fixed weeks only after the ordinary report has qualified.
// Both reads must agree on every quarter they share.
const fixedRows = (
  from: number,
  to: number,
  rolling: ReadonlyMap<number, Interval>
) =>
  Effect.gen(function* readFixedWeeks() {
    const sql = yield* SqlClient.SqlClient;
    const rows =
      yield* sql<SealedInterval>`SELECT bucket::float8 AS bucket,certificate,cells,
    encode(sha256(convert_to(to_jsonb(i)::text,'UTF8')),'hex') AS digest
    FROM ledger_intervals AS i WHERE bucket>=${from} AND bucket<${to} ORDER BY bucket`;
    if (rows.length !== buckets) {
      return;
    }
    const result = new Map<number, SealedInterval>();
    for (const [index, row] of rows.entries()) {
      const prior = rolling.get(row.bucket);
      if (
        row.bucket !== from + index * quarter ||
        (prior &&
          (!isDeepStrictEqual(prior.certificate, row.certificate) ||
            !isDeepStrictEqual(prior.cells, row.cells)))
      ) {
        return;
      }
      result.set(row.bucket, row);
    }
    return result;
  });

const stillCurrent = (
  started: number,
  checked: number,
  finished: number,
  expiresAt: number,
  from: number,
  zone: string
) =>
  started <= checked &&
  checked <= finished &&
  finished < expiresAt &&
  finished < started + 1000 &&
  zone === (process.env.LEDGER_ZONE ?? "UTC") &&
  completeWeeks(finished, zone)?.[0]?.from === from;

export const weeklyPeaks = (
  rolling: ReadonlyMap<number, Interval>,
  ranges: readonly Range[],
  history: PeakHistory,
  zone: string,
  started: number
) =>
  Effect.gen(function* clearedPeaks() {
    const weeks = completeWeeks(started, zone);
    const from = weeks?.[0]?.from;
    const to = weeks?.at(-1)?.to;
    const writer = Object.freeze({ ...history.writer });
    if (
      from === undefined ||
      to === undefined ||
      writer.pool !== process.env.POOL_NAME ||
      !ranges.every((range) => eligibleDay(range, rolling))
    ) {
      return;
    }
    // Never wait on the external reader inside a caller's transaction.
    const sql = yield* SqlClient.SqlClient;
    if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
      return;
    }
    yield* check(writer);
    const evidence = yield* Effect.tryPromise(async (signal) =>
      structuredClone(await history.read(signal))
    );
    if (!evidence) {
      return;
    }
    const rows = yield* fixedRows(from, to, rolling);
    const now = yield* Clock.currentTimeMillis;
    if (!rows || completeWeeks(now, zone)?.[0]?.from !== from) {
      return;
    }
    const result = verifiedPair(rows, writer, zone, now, evidence);
    if (!result) {
      return;
    }
    yield* check(writer);
    const finished = yield* Clock.currentTimeMillis;
    if (
      writer.pool !== process.env.POOL_NAME ||
      !stillCurrent(started, now, finished, evidence.expiresAt, from, zone)
    ) {
      return;
    }
    return result;
  }).pipe(
    Effect.timeout("1 second"),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.succeed(undefined)
    )
  );
