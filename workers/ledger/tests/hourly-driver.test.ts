import assert from "node:assert/strict";

import { Clock, Effect, Fiber, Layer } from "effect";
import { Reactivity } from "effect/reactivity";
import { SqlClient } from "effect/sql";
import type { SqlConnection } from "effect/sql";
import { TestClock } from "effect/testing";
import { test, vi } from "vitest";

import { runHourlyRead, runHourlyReadOn } from "../src/hourly-driver.ts";
import { LedgerError } from "../src/ingest.ts";
import { commitments, idle, now, zone } from "./hourly-evidence-fixture.ts";
import { reportClient } from "./report-client.ts";

const good = commitments(idle);
const bodies = idle.map(({ body }) => ({ body }));

// A database layer whose builds and releases are observable, as PgClient.layer
// opens a connection when built and closes its pool when released.
const database = (
  execute: SqlConnection.Connection["execute"],
  released: { count: number },
  built: { count: number }
) =>
  Layer.effect(SqlClient.SqlClient)(
    Effect.acquireRelease(
      Effect.sync(() => {
        built.count += 1;
      }).pipe(Effect.andThen(reportClient(execute))),
      () =>
        Effect.sync(() => {
          released.count += 1;
        })
    )
  ).pipe(Layer.provide(Reactivity.layer));

// Runs with a test clock set to `now`, handing the clock to the case.
const run = async <A, E>(
  effect: (clock: TestClock.TestClock) => Effect.Effect<A, E>,
  readZone = zone
) => {
  vi.stubEnv("LEDGER_ZONE", readZone);
  try {
    return await Effect.runPromise(
      Effect.scoped(
        Effect.result(
          Effect.gen(function* withClock() {
            const clock = yield* TestClock.make();
            yield* clock.setTime(now);
            return yield* effect(clock);
          })
        )
      )
    );
  } finally {
    vi.unstubAllEnvs();
  }
};
const incomplete = (outcome: LedgerError | undefined) => {
  assert.ok(outcome instanceof LedgerError);
  assert.equal(outcome.reason, "incomplete");
};

test("one read through the supplied layer, released afterwards", async () => {
  const released = { count: 0 };
  const result = await run((clock) =>
    runHourlyReadOn(
      database(() => Effect.succeed(bodies), released, { count: 0 }),
      good,
      clock
    )
  );
  assert.equal(result._tag, "Success");
  const hours = result._tag === "Success" ? result.success.hours : [];
  assert.equal(hours.length, 48);
  assert.ok(hours.every((h) => h.usage !== null));
  assert.equal(released.count, 1);
});

test("a layer that cannot be built is only an incomplete LedgerError", async () => {
  const result = await run((clock) =>
    runHourlyReadOn(
      Layer.effect(SqlClient.SqlClient)(Effect.fail("no database")),
      good,
      clock
    )
  );
  assert.equal(result._tag, "Failure");
  incomplete(result._tag === "Failure" ? result.failure : undefined);
});

test("a read that never answers times out after 20 seconds and releases the layer", async () => {
  const released = { count: 0 };
  const result = await run((clock) =>
    Effect.gen(function* timedOut() {
      const fiber = yield* Effect.forkChild(
        Effect.result(
          runHourlyReadOn(
            database(() => Effect.never, released, { count: 0 }),
            good,
            clock
          )
        )
      );
      yield* clock.adjust("19999 millis");
      assert.equal(fiber.pollUnsafe(), undefined);
      yield* clock.adjust("1 millis");
      // The case runs on the real clock, so a timeout left on it would take 20 s.
      return yield* Fiber.join(fiber).pipe(Effect.timeout("1 second"));
    })
  );
  assert.equal(result._tag, "Success");
  const inner = result._tag === "Success" ? result.success : undefined;
  assert.equal(inner?._tag, "Failure");
  incomplete(inner?._tag === "Failure" ? inner.failure : undefined);
  assert.equal(released.count, 1);
});

test("the read builds its own copy of the layer even when the caller already built it", async () => {
  const released = { count: 0 };
  const built = { count: 0 };
  const shared = database(() => Effect.succeed(bodies), released, built);
  const result = await run((clock) =>
    Effect.gen(function* insideCallerScope() {
      const report = yield* runHourlyReadOn(shared, good, clock);
      return {
        hours: report.hours.length,
        built: built.count,
        released: released.count,
      };
    }).pipe(Effect.provide(shared))
  );
  assert.equal(result._tag, "Success");
  // The caller's build plus the read's own; only the read's is released when it returns.
  assert.deepEqual(result._tag === "Success" ? result.success : undefined, {
    hours: 48,
    built: 2,
    released: 1,
  });
  assert.equal(released.count, 2);
});

test("a layer that never finishes building also times out after 20 seconds", async () => {
  const result = await run((clock) =>
    Effect.gen(function* stuckBuild() {
      const fiber = yield* Effect.forkChild(
        Effect.result(
          runHourlyReadOn(
            Layer.effect(SqlClient.SqlClient)(Effect.never),
            good,
            clock
          )
        )
      );
      yield* clock.adjust("19999 millis");
      assert.equal(fiber.pollUnsafe(), undefined);
      yield* clock.adjust("1 millis");
      // The case runs on the real clock, so a timeout left on it would take 20 s.
      return yield* Fiber.join(fiber).pipe(Effect.timeout("1 second"));
    })
  );
  assert.equal(result._tag, "Success");
  const inner = result._tag === "Success" ? result.success : undefined;
  assert.equal(inner?._tag, "Failure");
  incomplete(inner?._tag === "Failure" ? inner.failure : undefined);
});

test("runHourlyRead judges freshness by the system clock, not the caller's", async () => {
  // The evidence is fresh at the test clock's time, long before the system
  // clock's. A caller's clock, in its context or its layer, must not revive it.
  const released = { count: 0 };
  const result = await run((clock) => {
    const layer = Layer.merge(
      database(() => Effect.die("no query expected"), released, { count: 0 }),
      Layer.succeed(Clock.Clock, clock)
    );
    return runHourlyRead(layer, good).pipe(
      Effect.provideService(Clock.Clock, clock)
    );
    // UTC has no clock changes, so the read always reaches the evidence check.
  }, "UTC");
  assert.equal(result._tag, "Success");
  const hours = result._tag === "Success" ? result.success.hours : [];
  assert.equal(hours.length, 48);
  assert.ok(hours.every((h) => h.usage === null));
  assert.equal(released.count, 1);
});
