import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { WatchUnavailable } from "./failure.ts";
import type { Readiness, ReadinessHour } from "./report.ts";
import { observe } from "./supervisor.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

// Use the same clock as the writer lease. A skewed worker must neither
// extend the life of a probe nor delete observations before their time.
const databaseTime = Effect.gen(function* databaseTimeMillis() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ now: number }>`SELECT
    floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now`;
  if (!row || !Number.isSafeInteger(row.now)) {
    return yield* new WatchUnavailable({
      message: "Database time unavailable",
    });
  }
  return row.now;
});

export const initializeReadiness = (token: Generation) =>
  Effect.gen(function* createAvailability() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS watch_availability (
    at_ms BIGINT PRIMARY KEY CHECK (at_ms > 0 AND at_ms % 60000 = 0),
    failed BOOLEAN NOT NULL,
    checked_at BIGINT CHECK (checked_at >= at_ms AND checked_at < at_ms + 60000),
    closed BOOLEAN NOT NULL,
    generation BIGINT NOT NULL
  )`;
    yield* sql`UPDATE watch_availability SET checked_at=NULL
    WHERE checked_at IS NOT NULL AND generation IS DISTINCT FROM ${token.generation}`;
  });

// A supervisor checks the gateway even when there are no requests. A later
// envelope can add a missed failure but cannot erase one, including on restart.
export const collectReadiness = (
  token: Generation,
  file: string | undefined,
  retentionDays: number
) =>
  Effect.gen(function* collect() {
    const sample =
      file === undefined ? undefined : yield* observe(file, token.owner);
    yield* fenced(
      token,
      Effect.gen(function* mergeMinutes() {
        const sql = yield* SqlClient.SqlClient;
        const now = yield* databaseTime;
        yield* sql`DELETE FROM watch_availability WHERE at_ms < ${now - retentionDays * day}`;
        if (
          !sample ||
          sample.checkedAt > now ||
          now - sample.checkedAt > 90_000
        ) {
          return;
        }
        const current = Math.floor(sample.checkedAt / minute) * minute;
        for (const row of sample.minutes) {
          // Only the newest minute has a precise probe timestamp. Presence in a
          // later envelope from this owner seals the earlier minute.
          yield* sql`INSERT INTO watch_availability AS prior(at_ms,failed,checked_at,closed,generation)
          VALUES (${row.at},${row.failed},${row.at === current ? sample.checkedAt : null},${row.at < current},${token.generation})
          ON CONFLICT(at_ms) DO UPDATE SET
            failed = prior.failed OR excluded.failed,
            checked_at = GREATEST(prior.checked_at,excluded.checked_at),
            closed = prior.closed OR (prior.generation = excluded.generation AND excluded.closed)
          WHERE (excluded.failed AND NOT prior.failed)
             OR (prior.generation = excluded.generation AND excluded.closed AND NOT prior.closed)
             OR excluded.checked_at > COALESCE(prior.checked_at,0)`;
        }
      })
    );
  });

interface MinuteRow {
  readonly at: number;
  readonly failed: boolean;
  readonly closed: boolean;
}

const classify = (closed: number, failed: number): ReadinessHour["state"] => {
  if (closed !== 60) {
    return "unknown";
  }
  if (failed === 0) {
    return "ready";
  }
  return failed === 60 ? "not_ready" : "mixed";
};

export const readinessHours = (
  asOf: number,
  lastCheckedAt: number | null,
  rows: readonly MinuteRow[]
): Readiness => {
  const end = Math.floor(asOf / hour) * hour;
  const start = end - day;
  const byMinute = new Map<number, MinuteRow>();
  for (const row of rows) {
    if (row.at < start || row.at >= end || row.at % minute !== 0) {
      continue;
    }
    const previous = byMinute.get(row.at);
    byMinute.set(row.at, {
      at: row.at,
      closed: row.closed || previous?.closed === true,
      failed: row.failed || previous?.failed === true,
    });
  }
  const hours = Array.from({ length: 24 }, (_, index): ReadinessHour => {
    const from = start + index * hour;
    const to = from + hour;
    let observed = 0;
    let closed = 0;
    let failed = 0;
    for (let at = from; at < to; at += minute) {
      const row = byMinute.get(at);
      if (row) {
        observed += 1;
        closed += Number(row.closed);
        failed += Number(row.failed);
      }
    }
    return {
      from,
      to,
      expected: 60,
      observed,
      closed,
      failed,
      state: classify(closed, failed),
    };
  });
  const latest =
    lastCheckedAt !== null && lastCheckedAt <= asOf && lastCheckedAt > 0
      ? lastCheckedAt
      : null;
  return {
    asOf,
    lastCheckedAt: latest,
    fresh: latest !== null && asOf - latest <= 90_000,
    hours,
  };
};

// The read-only reporting role can use a view with the same four columns.
// A deployment without the optional view still serves the original status.
export const readReadiness = Effect.gen(function* reportReadiness() {
  const sql = yield* SqlClient.SqlClient;
  const [access] = yield* sql<{
    visible: boolean;
  }>`SELECT has_table_privilege(to_regclass('watch_availability'),'SELECT') AS visible`;
  if (access?.visible !== true) {
    return;
  }
  const now = yield* databaseTime;
  const end = Math.floor(now / hour) * hour;
  const [last] = yield* sql<{
    stamp: string | null;
  }>`SELECT max(checked_at)::text AS stamp FROM watch_availability WHERE checked_at <= ${now}`;
  const rows = yield* sql<{
    at: string;
    failed: boolean;
    closed: boolean;
  }>`SELECT at_ms::text AS at, failed, closed FROM watch_availability
    WHERE at_ms >= ${end - day} AND at_ms < ${end}`;
  return readinessHours(
    now,
    last?.stamp === null || last?.stamp === undefined
      ? null
      : Number(last.stamp),
    rows.map((row) => ({ ...row, at: Number(row.at) }))
  );
});
