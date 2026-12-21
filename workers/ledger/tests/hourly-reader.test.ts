import assert from "node:assert/strict";

import { Effect } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient, SqlError } from "effect/sql";
import type { SqlConnection } from "effect/sql";
import { TestClock } from "effect/testing";
import { test, vi } from "vitest";

import { quarter } from "../src/contracts.ts";
import { readHourlyUsage } from "../src/hourly-reader.ts";
import { day, LedgerError } from "../src/ingest.ts";
import { reportClient } from "./report-client.ts";

const zone = "Europe/Berlin";
// Local midnight on 16 January; the two complete preceding days are read.
const end = Date.UTC(2026, 0, 15, 23);
const start = end - 2 * day;
const now = end + 9 * 4 * quarter;
const row = (bucket: number, certified = bucket) => ({
  bucket,
  certificate: { bucket: certified, poolSafe: false, teams: [] },
  cells: [],
});
const idle = Array.from({ length: 192 }, (_, i) => row(start + i * quarter));

const run = (execute: SqlConnection.Connection["execute"], at = now) =>
  Effect.gen(function* readHours() {
    yield* TestClock.setTime(at);
    const client = yield* reportClient(execute);
    return yield* readHourlyUsage.pipe(
      Effect.provideService(SqlClient.SqlClient, client)
    );
  });
const outcome = async <A, E>(effect: Effect.Effect<A, E>) => {
  vi.stubEnv("LEDGER_ZONE", zone);
  try {
    return await Effect.runPromise(Effect.result(effect));
  } finally {
    vi.unstubAllEnvs();
  }
};
const provided = (execute: SqlConnection.Connection["execute"], at = now) =>
  run(execute, at).pipe(Effect.provide([Reactivity.layer, TestClock.layer()]));
const failure = (result: Awaited<ReturnType<typeof outcome>>) => {
  assert.equal(result._tag, "Failure");
  return result._tag === "Failure" ? result.failure : undefined;
};

test("reads exactly the two preceding local days with the key cast to a number", async () => {
  const result = await outcome(
    provided((text, params) => {
      assert.match(text, /SELECT bucket::float8 AS bucket,certificate,cells/u);
      assert.match(text, /FROM ledger_intervals/u);
      assert.match(text, /ORDER BY bucket/u);
      assert.deepEqual(params, [start, end]);
      return Effect.succeed(idle);
    })
  );
  assert.equal(result._tag, "Success");
  const hours = result._tag === "Success" ? result.success.hours : [];
  assert.equal(hours.length, 48);
  assert.ok(hours.every((h) => h.usage?.input === 0));
});

test("a storage key that disagrees with its certificate leaves that hour unknown", async () => {
  const swapped = idle.with(5, row(start + 5 * quarter, start + 4 * quarter));
  const result = await outcome(provided(() => Effect.succeed(swapped)));
  assert.equal(result._tag, "Success");
  const hours = result._tag === "Success" ? result.success.hours : [];
  assert.deepEqual(
    hours.flatMap((h, i) => (h.usage === null ? [i] : [])),
    [1]
  );
});

test("a day of unequal length reads no rows", async () => {
  // Berlin skips an hour on 29 March 2026; the next day reads 28 and 29 March.
  const result = await outcome(
    provided(() => Effect.die("no query expected"), Date.UTC(2026, 2, 30, 9))
  );
  assert.equal(result._tag, "Success");
  const report = result._tag === "Success" ? result.success : undefined;
  assert.equal(report?.unequalExposure, true);
  assert.deepEqual(report?.hours, []);
});

test("a database failure is only an incomplete LedgerError", async () => {
  const error = failure(
    await outcome(
      provided(() =>
        Effect.fail(
          new SqlError.SqlError({
            reason: new SqlError.UnknownError({
              cause: new Error("synthetic"),
              message: "synthetic",
              operation: "execute",
            }),
          })
        )
      )
    )
  );
  assert.ok(error instanceof LedgerError);
  assert.equal(error.reason, "incomplete");
});

test("a malformed stored row leaves only its hour unknown", async () => {
  // Stored rows are untyped JSON; a null certificate must not slip through.
  const nulled: readonly unknown[] = idle.map((r, i) =>
    i === 7 ? { ...r, certificate: null } : r
  );
  const result = await outcome(provided(() => Effect.succeed(nulled)));
  assert.equal(result._tag, "Success");
  const hours = result._tag === "Success" ? result.success.hours : [];
  assert.deepEqual(
    hours.flatMap((h, i) => (h.usage === null ? [i] : [])),
    [1]
  );
});
