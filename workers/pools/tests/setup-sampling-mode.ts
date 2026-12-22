import assert from "node:assert/strict";
import path from "node:path";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { WriterSignals } from "gateway/managed";
import type { WriterCondition } from "gateway/managed";
import type { Generation } from "iii-effect-adapters/generation";

import { monitorDatabase } from "../../watch/src/runtime.ts";
import {
  inactiveSampling,
  whenSamplingExpected,
} from "../../watch/src/sampling-mode.ts";
import {
  publishSamplingMode,
  writeSamplingMode,
} from "../src/sampling-mode.ts";
import { address } from "../src/setup/address.ts";
import type { prepare } from "./setup-logins.ts";

type Logins = Awaited<ReturnType<typeof prepare>>;

export const firstSamplingMode = async (
  { query, run }: Logins,
  token: Generation,
  dir: string
) => {
  const view = "pool_watch.pool_sampling_mode";
  const table = "public.pool_sampling_mode";
  const write = async (mode: "snapshot_only" | "expected") =>
    await run("pool_writer", writeSamplingMode(token, mode));
  const read = async () => await run("pool_watch", inactiveSampling(token));
  assert.equal(await read(), undefined);
  // Run the real Watch client against a stricter database default.
  // An older transaction snapshot could miss a completed mode write.
  await query(
    "pool_owner",
    "ALTER DATABASE managed SET default_transaction_isolation = 'repeatable read'"
  );
  try {
    await Effect.runPromise(
      whenSamplingExpected(
        token,
        Effect.gen(function* beforePublication() {
          const sql = yield* SqlClient.SqlClient;
          assert.deepEqual(yield* sql`SHOW transaction_isolation`, [
            { transaction_isolation: "read committed" },
          ]);
          // The mode row does not exist yet. Publication must still defer.
          assert.equal(
            yield* Effect.promise(async () => await write("snapshot_only")),
            false
          );
        })
      ).pipe(
        Effect.provide(monitorDatabase(address(path.join(dir, "pool_watch"))))
      )
    );
  } finally {
    await query(
      "pool_owner",
      "ALTER DATABASE managed RESET default_transaction_isolation"
    );
  }
  assert.equal(await read(), undefined);
  const codes: WriterCondition[] = [];
  const publish = async (fresh: () => boolean, ttlMs: number) => {
    await Effect.runPromise(
      publishSamplingMode("snapshot_only")(
        { token, fresh, isStopped: () => false },
        {
          database: address(path.join(dir, "pool_writer")),
          renewMs: 2000,
          ttlMs,
        }
      ).pipe(
        Effect.provideService(WriterSignals, {
          record: (code) => {
            codes.push(code);
          },
          generation: () => assert.fail(),
          fault: () => assert.fail(),
        })
      )
    );
  };
  await query(
    "pool_owner",
    `REVOKE INSERT(pool, owner, generation, mode) ON ${table} FROM pool_writer`
  );
  await publish(() => true, 3300);
  assert.deepEqual(codes, ["sampling_mode_unconfirmed"]);
  assert.equal(await read(), undefined);
  await query(
    "pool_owner",
    `GRANT INSERT(pool, owner, generation, mode) ON ${table} TO pool_writer`
  );
  let paused = true;
  const resumed = publish(() => !paused, 7000);
  assert.equal(await read(), undefined);
  assert.deepEqual(codes, ["sampling_mode_unconfirmed"]);
  paused = false;
  await resumed;
  assert.deepEqual(codes, [
    "sampling_mode_unconfirmed",
    "sampling_snapshot_only",
  ]);
  assert.equal(await read(), "snapshot_only");
  assert.equal(await write("snapshot_only"), true);
  assert.equal(await write("expected"), false);
  assert.equal(await read(), "snapshot_only");
  assert.deepEqual(await query("pool_watch", `SELECT mode FROM ${view}`), [
    { mode: "snapshot_only" },
  ]);
  await Promise.all(
    [
      `SELECT * FROM ${table}`,
      `UPDATE ${view} SET mode='off'`,
      `DELETE FROM ${view}`,
      `INSERT INTO ${view} SELECT * FROM ${view}`,
    ].map(async (text) => {
      await assert.rejects(query("pool_watch", text));
    })
  );
  await Promise.all(
    ["pool_access", "pool_ledger", "pool_sampler", "pool_tools"].map(
      async (role) => {
        await assert.rejects(query(role, `SELECT mode FROM ${table}`));
        await assert.rejects(query(role, `SELECT mode FROM ${view}`));
      }
    )
  );
  await assert.rejects(query("pool_writer", `SELECT since_ms FROM ${table}`));
  await assert.rejects(query("pool_writer", `DELETE FROM ${table}`));
  await query("pool_owner", `REVOKE SELECT ON ${view} FROM pool_watch`);
  assert.equal(await read(), undefined);
  await query("pool_owner", `GRANT SELECT ON ${view} TO pool_watch`);
  console.log(
    "Snapshot-only confirmed, replacement in place refused, mode grants checked"
  );
};

export const nextSamplingMode = async (
  { query, run }: Logins,
  previous: Generation,
  next: Generation
) => {
  const read = async () => await run("pool_watch", inactiveSampling(next));
  assert.equal(await run("pool_watch", inactiveSampling(previous)), undefined);
  assert.equal(await read(), undefined);
  assert.equal(
    await run("pool_writer", writeSamplingMode(next, "expected")),
    true
  );
  await assert.rejects(run("pool_writer", writeSamplingMode(previous, "off")));
  assert.deepEqual(
    await query(
      "pool_watch",
      "SELECT mode, generation::int FROM pool_watch.pool_sampling_mode"
    ),
    [{ mode: "expected", generation: next.generation }]
  );
  assert.equal(await read(), undefined);
  console.log(
    "Delayed successor, expected mode and retired-writer refusal checked"
  );
};
