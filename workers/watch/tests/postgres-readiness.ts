import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { acquire, fenced, release } from "iii-effect-adapters/generation";

import { readStatus } from "../src/queries.ts";
import {
  collectReadiness,
  initializeReadiness,
  readReadiness,
} from "../src/readiness.ts";
import { Status } from "../src/report.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const operationsRole = Effect.gen(function* checkView() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE ROLE watch_reader NOLOGIN`;
  yield* sql`CREATE SCHEMA watch_reports`;
  yield* sql`GRANT USAGE ON SCHEMA watch_reports TO watch_reader`;
  yield* sql.withTransaction(
    Effect.gen(function* noView() {
      yield* sql`SET LOCAL ROLE watch_reader`;
      yield* sql`SET LOCAL search_path = watch_reports`;
      assert.equal(yield* readReadiness, undefined);
    })
  );
  yield* sql`CREATE VIEW watch_reports.watch_availability AS
    SELECT at_ms, failed, checked_at, closed FROM public.watch_availability`;
  yield* sql`GRANT SELECT ON watch_reports.watch_availability TO watch_reader`;
  yield* sql.withTransaction(
    Effect.gen(function* throughView() {
      yield* sql`SET LOCAL ROLE watch_reader`;
      yield* sql`SET LOCAL search_path = watch_reports`;
      const [rights] = yield* sql`SELECT
        has_table_privilege('public.watch_availability','SELECT') AS direct,
        has_table_privilege('watch_availability','UPDATE') AS editable`;
      assert.deepEqual(rights, { direct: false, editable: false });
      const [row] = yield* sql`SELECT * FROM watch_availability LIMIT 1`;
      assert.ok(row);
      assert.deepEqual(Object.keys(row).toSorted(), [
        "at_ms",
        "checked_at",
        "closed",
        "failed",
      ]);
      const report = yield* readReadiness;
      assert.equal(report?.fresh, true);
      assert.ok(report.hours.some((slot) => slot.state === "mixed"));
    })
  );
  yield* sql`DROP VIEW watch_reports.watch_availability`;
  yield* sql`DROP SCHEMA watch_reports`;
  yield* sql`DROP ROLE watch_reader`;
});

export const verifyReadiness = Effect.scoped(
  Effect.gen(function* readiness() {
    const sql = yield* SqlClient.SqlClient;
    const pool = randomUUID();
    const directory = mkdtempSync(path.join(tmpdir(), "watch-hours-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        rmSync(directory, { recursive: true, force: true });
      })
    );
    const file = path.join(directory, "availability.json");
    const clock = yield* TestClock.make();
    const timed = Effect.provideService(Clock.Clock, clock);
    const status = readStatus().pipe(timed);
    const operational = readReadiness.pipe(timed);
    const write = (
      owner: string,
      checkedAt: number,
      minutes: readonly { at: number; failed: boolean }[]
    ) => {
      const pending = path.join(directory, "next");
      writeFileSync(pending, JSON.stringify({ owner, checkedAt, minutes }), {
        mode: 0o600,
      });
      renameSync(pending, file);
    };
    const first = yield* acquire(pool, randomUUID(), 60_000);
    yield* fenced(first, initializeReadiness(first));
    const ingest = collectReadiness(first, file, 15).pipe(timed);
    const [stamp] = yield* sql<{
      now: number;
    }>`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS now`;
    assert.ok(stamp);
    const { now } = stamp;
    const current = Math.floor(now / minute) * minute;
    const previous = current - minute;
    const end = Math.floor(now / hour) * hour - hour;
    yield* clock.setTime(now - 5 * minute);
    yield* ingest;
    const baseline = yield* status;
    assert.ok(!Object.hasOwn(baseline, "readiness"));
    const empty = yield* operational;
    assert.ok(empty);
    assert.equal(empty.fresh, false);
    assert.equal(empty.lastCheckedAt, null);
    assert.ok(empty.asOf >= now);
    assert.equal(empty.hours.length, 24);
    assert.ok(
      empty.hours.every((row) => row.observed === 0 && row.state === "unknown")
    );
    for (const time of [now - 5 * minute, now + 5 * minute]) {
      yield* clock.setTime(time);
      write(first.owner, time, [
        { at: Math.floor(time / minute) * minute, failed: true },
      ]);
      yield* ingest;
      assert.equal((yield* operational)?.lastCheckedAt, null);
    }
    // Simulate a stalled publisher with 59 closed minutes and one open failure.
    yield* sql`INSERT INTO watch_availability(at_ms,failed,checked_at,closed,generation)
      SELECT t,t=${end - minute},t+10,t<${end - minute},${first.generation}
      FROM generate_series(${end - hour}::bigint,${end - minute}::bigint,60000) t`;
    const partial = yield* operational;
    yield* clock.setTime(now - 5 * minute);
    assert.deepEqual(yield* status, baseline);
    assert.equal(partial?.fresh, false);
    assert.deepEqual(
      partial?.hours.find((slot) => slot.to === end),
      {
        from: end - hour,
        to: end,
        expected: 60,
        observed: 60,
        closed: 59,
        failed: 1,
        state: "unknown",
      }
    );
    yield* sql`UPDATE watch_availability SET closed=true WHERE at_ms=${end - minute}`;

    write(first.owner, current - 2, [{ at: previous, failed: false }]);
    yield* ingest;
    yield* ingest;
    write(first.owner, current - 1, [{ at: previous, failed: true }]);
    yield* ingest;
    write(first.owner, now, [
      { at: previous, failed: false },
      { at: current, failed: true },
    ]);
    yield* ingest;
    const observed = yield* status;
    assert.ok(Schema.is(Status)(observed));
    assert.deepEqual(observed, baseline);
    const active = yield* operational;
    assert.equal(active?.lastCheckedAt, now);
    assert.equal(active?.fresh, true);
    assert.equal(active?.hours.find((row) => row.to === end)?.state, "mixed");
    assert.ok(!JSON.stringify(observed).includes(first.owner));
    const pair = sql`SELECT failed, closed FROM watch_availability WHERE at_ms >= ${previous} ORDER BY at_ms`;
    assert.deepEqual(yield* pair, [
      { failed: true, closed: true },
      { failed: true, closed: false },
    ]);
    yield* operationsRole;

    // Fast application time cannot evict a recent failure, even with no file.
    const expired = current - 16 * day;
    yield* sql`INSERT INTO watch_availability(at_ms,failed,closed,generation)
      VALUES (${expired},true,true,${first.generation})`;
    yield* clock.setTime(now + 16 * day);
    yield* collectReadiness(first, undefined, 15).pipe(timed);
    assert.deepEqual(
      yield* sql`SELECT 1 FROM watch_availability WHERE at_ms=${expired}`,
      []
    );
    assert.equal((yield* pair).length, 2);
    assert.equal((yield* operational)?.fresh, true);

    yield* release(first);
    const second = yield* acquire(pool, randomUUID(), 60_000);
    yield* fenced(second, initializeReadiness(second));
    assert.equal((yield* Effect.result(ingest))._tag, "Failure");
    const next = collectReadiness(second, file, 15).pipe(timed);
    yield* next;
    assert.equal((yield* operational)?.lastCheckedAt, null);
    yield* clock.setTime(now - 5 * minute);
    assert.deepEqual(yield* status, baseline);
    write(second.owner, now, [{ at: current, failed: false }]);
    yield* next;
    assert.equal((yield* operational)?.fresh, true);
    // An unfinished minute shared across generations cannot be closed by
    // the replacement's ring, even when it includes a successful observation.
    yield* sql`UPDATE watch_availability SET closed=false WHERE at_ms=${previous}`;
    write(second.owner, now, [
      { at: previous, failed: false },
      { at: current, failed: false },
    ]);
    yield* next;
    yield* next;
    assert.deepEqual(yield* pair, [
      { failed: true, closed: false },
      { failed: true, closed: false },
    ]);
    assert.deepEqual(yield* status, baseline);
    yield* release(second);
  })
);
