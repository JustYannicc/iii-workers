import assert from "node:assert/strict";

import { Effect, Fiber, Layer } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient } from "effect/sql";
import type { SqlConnection } from "effect/sql";
import { TestClock } from "effect/testing";
import { test, vi } from "vitest";

import { quarter } from "../src/contracts.ts";
import { runHourlyRead } from "../src/hourly-driver.ts";
import { day, LedgerError } from "../src/ingest.ts";
import { reportClient } from "./report-client.ts";

const end = Date.UTC(2026, 0, 15, 23);
const start = end - 2 * day;
const now = end + 9 * 4 * quarter;
const idle = Array.from({ length: 192 }, (_, i) => {
  const bucket = start + i * quarter;
  return {
    bucket,
    certificate: { bucket, poolSafe: false, teams: [] },
    cells: [],
  };
});

// A database layer whose release is observable, as PgClient.layer closes its pool.
const database = (
  execute: SqlConnection.Connection["execute"],
  released: { count: number }
) =>
  Layer.effect(SqlClient.SqlClient)(
    Effect.acquireRelease(reportClient(execute), () =>
      Effect.sync(() => {
        released.count += 1;
      })
    )
  ).pipe(Layer.provide(Reactivity.layer));

const run = async <A, E>(effect: Effect.Effect<A, E, TestClock.TestClock>) => {
  vi.stubEnv("LEDGER_ZONE", "Europe/Berlin");
  try {
    return await Effect.runPromise(
      Effect.result(
        Effect.gen(function* withClock() {
          yield* TestClock.setTime(now);
          return yield* effect;
        })
      ).pipe(Effect.provide([Reactivity.layer, TestClock.layer()]))
    );
  } finally {
    vi.unstubAllEnvs();
  }
};

test("one read through the supplied layer, released afterwards", async () => {
  const released = { count: 0 };
  const result = await run(
    runHourlyRead(database(() => Effect.succeed(idle), released))
  );
  assert.equal(result._tag, "Success");
  const hours = result._tag === "Success" ? result.success.hours : [];
  assert.equal(hours.length, 48);
  assert.equal(released.count, 1);
});

test("a layer that cannot be built is only an incomplete LedgerError", async () => {
  const result = await run(
    runHourlyRead(Layer.effect(SqlClient.SqlClient)(Effect.fail("no database")))
  );
  assert.equal(result._tag, "Failure");
  const error = result._tag === "Failure" ? result.failure : undefined;
  assert.ok(error instanceof LedgerError);
  assert.equal(error.reason, "incomplete");
});

test("a read that never answers times out after 20 seconds and releases the layer", async () => {
  const released = { count: 0 };
  const result = await run(
    Effect.gen(function* timedOut() {
      const fiber = yield* Effect.forkChild(
        Effect.result(runHourlyRead(database(() => Effect.never, released)))
      );
      yield* TestClock.adjust("19999 millis");
      assert.equal(fiber.pollUnsafe(), undefined);
      yield* TestClock.adjust("1 millis");
      return yield* Fiber.join(fiber);
    })
  );
  assert.equal(result._tag, "Success");
  const inner = result._tag === "Success" ? result.success : undefined;
  assert.equal(inner?._tag, "Failure");
  const error = inner?._tag === "Failure" ? inner.failure : undefined;
  assert.ok(error instanceof LedgerError);
  assert.equal(error.reason, "incomplete");
  assert.equal(released.count, 1);
});
