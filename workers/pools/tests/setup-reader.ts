import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, release } from "iii-effect-adapters/generation";
import { quarter } from "ledger/contracts";
import { day } from "ledger/ingest";
import { usageAnswer, usageWindow } from "ledger/testing";

import { openOutbox } from "../../gateway/src/team/outbox.ts";
import { readUsage } from "../../ledger/src/usage-coverage.ts";
import type { UsageSnapshot } from "../../ledger/src/usage-coverage.ts";
import { initialize } from "../src/setup/initialize.ts";
import { grantRestartCoverage } from "../src/setup/permissions.ts";
import type { prepare } from "./setup-logins.ts";

export const restartWindow = (now = Date.now()) => {
  const previousUtcNoon = Math.floor(now / day) * day - day / 2;
  return usageWindow(previousUtcNoon, 1, "UTC");
};

export const restartReport = (
  window: ReturnType<typeof restartWindow>,
  snapshot: Pick<UsageSnapshot, "rows" | "lost">
) =>
  usageAnswer({
    ...snapshot,
    window,
    days: 1,
    zone: "UTC",
    breakdown: false,
    enrollment: window.ranges.map((range) => ({ ...range, total: 3 })),
  }).current;

// Exercise the report with a real restricted login, including a missing
// column grant. Keep the fixture away from the writer's current quarter.
export const checkRestartReader = async (
  { run, query }: Awaited<ReturnType<typeof prepare>>,
  database = "managed"
) => {
  const [claim] = await query<{
    owner: string;
    first: string;
  }>(
    "pool_owner",
    `SELECT tableowner AS owner, first_bucket::text AS first
    FROM pg_tables CROSS JOIN gateway_usage_progress
    WHERE schemaname='public' AND tablename='gateway_usage_writer'`,
    database
  );
  assert.ok(claim);
  const time = process.env.READER_UTC;
  assert.ok(time === "00:36:23" || time === "12:00:00");
  const today = new Date().toISOString().slice(0, 10);
  const now = Date.parse(`${today}T${time}Z`);
  const window = restartWindow(now);
  console.log("Restart reader UTC:", new Date(now).toISOString(), database);
  const from = window.to - day;
  const gap = window.to - quarter;
  const read = async () => {
    const snapshot = await run("pool_ledger", readUsage(window), database);
    const report = restartReport(window, snapshot);
    return {
      access: snapshot.access,
      state: report.state,
      tokens: report.pool?.tokens,
    };
  };
  const owner = async (text: string) =>
    await query("pool_owner", text, database);
  const grant = async (text: string) =>
    await query(claim.owner, text, database);
  await owner(`UPDATE gateway_usage_progress SET first_bucket=${from}`);
  await owner(`INSERT INTO ledger_intervals
    SELECT b,jsonb_build_object('bucket',b,'poolSafe',b=${from},'teams','[]'::jsonb,'witnessVersion',1),
    CASE WHEN b=${from} THEN '[{"team":"blue","measuredTokens":303,"summary":{"requests":3,"input":300,"output":3}}]'::jsonb
    ELSE '[]'::jsonb END FROM generate_series(${from}::bigint,${gap - quarter}::bigint,${quarter}) b`);
  await owner(
    `INSERT INTO gateway_usage_ranges VALUES (1,${gap},${gap},${window.to},true)`
  );
  await owner(`INSERT INTO ledger_usage_losses VALUES (${gap},1,true)`);
  const complete = { access: "ready", state: "complete", tokens: 303 };
  assert.deepEqual(await read(), complete);
  await grant(
    "REVOKE SELECT(generation) ON gateway_usage_writer FROM pool_ledger"
  );
  assert.deepEqual(await read(), {
    access: "claim",
    state: "missing",
    tokens: undefined,
  });
  await grant(
    "GRANT SELECT(generation) ON gateway_usage_writer TO pool_ledger"
  );
  assert.deepEqual(await read(), complete);
  await owner(`DELETE FROM ledger_usage_losses WHERE bucket=${gap}`);
  const partial = await read();
  assert.equal(partial.state, "missing");
  await owner(`DELETE FROM gateway_usage_ranges WHERE first_bucket=${gap}`);
  await owner(
    `DELETE FROM ledger_intervals WHERE bucket BETWEEN ${from} AND ${gap}`
  );
  await owner(`UPDATE gateway_usage_progress SET first_bucket=${claim.first}`);
  console.log(
    "Restricted restart report checked with and without the generation grant"
  );
};

// The signed inventory checks content. Confirm runtime access separately
// on a clone restored with the legacy writer as owner of the claim.
export const restartRestoredWriter = async (
  db: Awaited<ReturnType<typeof prepare>>
) => {
  const run = async <A, E>(
    role: string,
    program: Effect.Effect<A, E, SqlClient.SqlClient>
  ) => await db.run(role, program, "restored");
  const init = SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(initialize)
  );
  await run(
    "pool_writer",
    SqlClient.SqlClient.use(
      (sql) =>
        sql`REVOKE SELECT(generation) ON gateway_usage_writer FROM pool_ledger`
    )
  );
  assert.equal(await run("pool_owner", Effect.flip(init)), "restart_claim");
  assert.equal(await run("pool_writer", grantRestartCoverage), "granted");
  await run("pool_owner", init);
  const generation = await run(
    "pool_writer",
    Effect.gen(function* restart() {
      const token = yield* acquire("example", randomUUID(), 60_000);
      yield* openOutbox(token, true);
      yield* release(token);
      return token.generation;
    })
  );
  const ledger = async (text: string) =>
    await db.query("pool_ledger", text, "restored");
  assert.deepEqual(
    await ledger("SELECT generation::float8 FROM gateway_usage_writer"),
    [{ generation }]
  );
  await assert.rejects(ledger("SELECT pool FROM gateway_usage_writer"));
  await assert.rejects(ledger("SELECT singleton FROM gateway_usage_writer"));
  await assert.rejects(
    ledger("UPDATE gateway_usage_writer SET generation=1 WHERE false")
  );
  await checkRestartReader(db, "restored");
};
