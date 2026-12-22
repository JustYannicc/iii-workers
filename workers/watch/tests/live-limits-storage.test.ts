import assert from "node:assert/strict";
import { rmSync } from "node:fs";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { LiveLimitsView } from "health-contract/live-limits";
import { afterAll, test } from "vitest";

import { aliases, initializeHistory } from "../src/aliases.ts";
import { encodeCapture } from "../src/capture-layout.ts";
import { initializePolicy, savePolicy } from "../src/policy.ts";
import { readLiveLimits } from "../src/queries.ts";
import { ranks } from "../src/reading-order.ts";
import { minute, route, start } from "./claude-data.ts";
import { directory, timed } from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

const clock = (m: number) => start + m * minute;

const capture = (time: number, used: number, regular = true) =>
  Effect.gen(function* insert() {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* aliases;
    const routes = [route(time, [used, used], "first", "model", time)];
    const payload = encodeCapture({ at: time, regular, routes });
    const proof = names.order.seal(time, payload, ranks(routes));
    yield* sql`INSERT INTO watch_readings(at_ms,payload,proof) VALUES (${time},${payload},${proof})`;
  });

test("Watch pins small-team balances to one closing minute across readers and enrollment changes", async ({
  onTestFinished,
}) => {
  const db = await startPostgres();
  onTestFinished(async () => {
    await db.close();
  });
  const run = async <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(pgliteClient(db))));
  const read = async (m: number) => await run(timed(clock(m), readLiveLimits));
  const enroll = (m: number, n: number) =>
    SqlClient.SqlClient.use(
      (sql) =>
        sql`INSERT INTO access_enrollment VALUES ('team',${clock(m)},${n})`
    );
  await run(
    Effect.gen(function* seed() {
      const sql = yield* SqlClient.SqlClient;
      yield* initializeHistory;
      yield* initializePolicy;
      yield* savePolicy({
        annualLimit: null,
        failureRate: 0.05,
        otherMonthlyUsd: 0,
        prices: [],
        reserve: 0.35,
        weekStartsOn: 1,
        zone: "UTC",
      });
      yield* sql`CREATE TABLE access_enrollment_status (verified boolean, cutoff bigint)`;
      yield* sql`INSERT INTO access_enrollment_status VALUES(true,null)`;
      yield* sql`CREATE TABLE access_enrollment (team text,at_ms bigint,enrolled integer)`;
      yield* capture(start - 1, 3549);
      yield* capture(clock(1), 7001);
    })
  );
  assert.equal(await read(1), undefined);
  await run(enroll(-5, 2));
  const first = await read(1);
  assert.ok(Schema.is(LiveLimitsView)(first));
  assert.equal(first.cadence, "quarter");
  assert.equal(first.asOf, start);
  assert.equal(first.expiresAt, clock(15));
  assert.equal(first.reservePercent, 35);
  assert.deepEqual(
    first.rows.map((r) => r.percent),
    [60, 60]
  );
  await run(capture(clock(7), 9401));
  assert.deepEqual(await read(7), first);
  await run(capture(clock(15), 5432));
  const next = await read(15);
  assert.equal(next?.rows[0]?.percent, 40);
  await run(enroll(16, 3));
  const changed = await read(17);
  assert.equal(changed?.cadence, "quarter");
  await run(capture(clock(30), 3456));
  await run(capture(clock(30) + 1, 9999, false));
  const precise = await read(31);
  assert.equal(precise?.cadence, "live");
  assert.equal(precise?.rows[0]?.percent, 65.44);
  assert.equal(await read(32), undefined);
  await run(enroll(32, 1));
  const reduced = await read(33);
  assert.equal(reduced?.rows[0]?.percent, 60);
  assert.equal(await read(45), undefined);
  await run(capture(clock(45), 2411));
  await run(capture(clock(45) - 1, 8021));
  assert.equal(await read(46), undefined);
  await run(capture(clock(60), 3011));
  await run(
    SqlClient.SqlClient.use(
      (sql) => sql`UPDATE access_enrollment_status SET verified=false`
    )
  );
  assert.equal(await read(60), undefined);
});
