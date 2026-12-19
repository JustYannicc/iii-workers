import assert from "node:assert/strict";

import { Effect, Fiber, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient, Statement } from "effect/sql";
import type { SqlConnection } from "effect/sql";
import { TestClock } from "effect/testing";
import { test, vi } from "vitest";

import { empty } from "../src/aggregate.ts";
import { quarter } from "../src/contracts.ts";
import { day } from "../src/ingest.ts";
import { report } from "../src/queries.ts";
import type { PeakHistory } from "../src/queries.ts";

const writer = { pool: "example", owner: "writer", generation: 1 };
const end = Date.UTC(2026, 11, 17);
const first = end - 14 * day;
const key = { team: "one", provider: "example", model: "small" };
const seals = Array.from({ length: 14 * 96 }, (_, index) => ({
  bucket: first + index * quarter,
  digest: index.toString(16).padStart(64, "0"),
}));
const proof = {
  ...writer,
  zone: "UTC",
  clearedAt: end,
  expiresAt: end + day,
  seals,
};
const counts = new Map([
  [first, 5],
  [end - quarter, 7],
]);
const rows = seals.map(({ bucket, digest }) => {
  const requests = counts.get(bucket) ?? 3;
  const active = bucket % day === 0 || bucket === end - quarter;
  return {
    bucket,
    digest,
    certificate: {
      bucket,
      poolSafe: active,
      teams: active ? [key.team] : [],
      segments: active,
      cells: active ? [key] : [],
    },
    cells: active
      ? [
          {
            ...key,
            summary: {
              ...empty(),
              attempts: requests,
              requests,
              input: requests,
            },
          },
        ]
      : [],
  };
});

// Compile actual statements with an in-memory connection. No lease or
// commitment query should run on behalf of an ordinary caller.
const unsupported = () => Effect.die("unexpected query");
const unexpectedFragment = () => {
  throw new Error("expected only bound values in report queries");
};
const verify = Effect.gen(function* testOptionalRead() {
  const calls: string[] = [];
  const connection: SqlConnection.Connection = {
    execute(text, params) {
      if (text.includes("FROM pool_leases")) {
        assert.deepEqual(params, [writer.pool, writer.owner]);
        calls.push("lease");
        return Effect.succeed([{ generation: "1" }]);
      }
      assert.deepEqual(params, [first, end]);
      calls.push(text.includes("AS digest") ? "commitments" : "ordinary");
      return Effect.succeed(rows);
    },
    executeRaw: unsupported,
    executeStream: () => Stream.empty,
    executeUnprepared: unsupported,
    executeValues: unsupported,
    executeValuesUnprepared: unsupported,
  };
  const sql = yield* SqlClient.make({
    acquirer: Effect.succeed(connection),
    compiler: Statement.makeCompiler({
      dialect: "pg",
      onCustom: unexpectedFragment,
      onIdentifier: unexpectedFragment,
      onRecordUpdate: unexpectedFragment,
      placeholder: (index) => `$${index}`,
    }),
    driver: "pg",
    spanAttributes: [],
  });
  const weekly = (history?: PeakHistory) =>
    report(
      { days: 7 },
      () => Effect.succeed({ since: first, intervals: [] }),
      history
    ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
  yield* TestClock.setTime(end);
  const ordinary = yield* weekly();
  assert.deepEqual(calls, ["ordinary"]);
  assert.equal(Object.hasOwn(ordinary, "weeklyPeakRequests"), false);
  const { weeklyPeakRequests, ...unchanged } = yield* weekly({
    writer,
    read: async () => await Promise.resolve(proof),
  });
  assert.deepEqual(calls, [
    "ordinary",
    "ordinary",
    "lease",
    "commitments",
    "lease",
  ]);
  assert.deepEqual(weeklyPeakRequests, { previous: 5, current: 7 });
  assert.deepEqual(unchanged, ordinary);
  const partial = { ...proof, seals: seals.slice(1) };
  assert.deepEqual(
    yield* weekly({ writer, read: async () => await Promise.resolve(partial) }),
    ordinary
  );
  const started = Promise.withResolvers<AbortSignal>();
  const delayed = Promise.withResolvers<typeof proof>();
  const fiber = yield* Effect.forkChild(
    weekly({
      writer,
      read: async (signal) => {
        started.resolve(signal);
        return await delayed.promise;
      },
    })
  );
  const signal = yield* Effect.promise(async () => await started.promise);
  yield* TestClock.adjust("1 second");
  assert.deepEqual(yield* Fiber.join(fiber), ordinary);
  assert.equal(signal.aborted, true);
  delayed.resolve(proof);
});

test("weekly peaks are optional and incomplete or stalled history leaves the ordinary report intact", async () => {
  vi.stubEnv("POOL_NAME", writer.pool);
  vi.stubEnv("LEDGER_ZONE", "UTC");
  try {
    await Effect.runPromise(
      verify.pipe(Effect.provide([Reactivity.layer, TestClock.layer()]))
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
