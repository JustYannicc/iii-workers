import assert from "node:assert/strict";

import { Cause, Clock, Deferred, Effect, Fiber } from "effect";
import { SqlError } from "effect/sql";
import { TestClock } from "effect/testing";
import { LeaseLost } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { LedgerError } from "../src/ingest.ts";
import { maintenanceRuns } from "../src/maintenance-runs.ts";

const failure = (reason: SqlError.SqlErrorReason) =>
  new SqlError.SqlError({ reason });
const details = { cause: new Error("private detail"), operation: "query" };
const refused = failure(
  new SqlError.ConnectionError({ ...details, operation: "connect" })
);

// Every run's start in seconds, and what it told Ledger's status.
const watched = Effect.gen(function* watch() {
  const starts: number[] = [];
  const states: string[] = [];
  const run = yield* maintenanceRuns((outcome) => {
    states.push(outcome);
  });
  const started = Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      starts.push(now / 1000);
      return now / 1000;
    })
  );
  return { run, started, starts, states };
});

const onClock = async <A>(body: Effect.Effect<A, unknown>) =>
  await Effect.runPromise(body.pipe(Effect.provide(TestClock.layer())));

test.each([0.5, 2, 4, 7, 11, 16])(
  "a database back after %s seconds is ready before the pool gives up at 20",
  async (backAt) => {
    await onClock(
      Effect.gen(function* outage() {
        const { run, started, starts, states } = yield* watched;
        const first = yield* Effect.forkChild(
          run(
            started.pipe(
              Effect.flatMap((now) =>
                // The three quick connection attempts of a real run take this long.
                now < backAt
                  ? Effect.andThen(Effect.sleep("500 millis"), refused)
                  : Effect.void
              )
            )
          )
        );
        yield* TestClock.adjust("500 millis");
        assert.equal(yield* Fiber.join(first), "retry");
        assert.deepEqual(states, ["retry"]);
        yield* TestClock.adjust("17500 millis");
        assert.equal(states.at(-1), "ready");
        const tries = starts.length;
        yield* TestClock.adjust("1 hour");
        assert.equal(starts.length, tries);
      }).pipe(Effect.scoped)
    );
  }
);

test("a run that always fails is never called ready and is tried ever less often", async () => {
  await onClock(
    Effect.gen(function* broken() {
      const { run, started, starts, states } = yield* watched;
      const timedOut = failure(new SqlError.StatementTimeoutError(details));
      assert.equal(
        yield* run(started.pipe(Effect.andThen(Effect.fail(timedOut)))),
        "retry"
      );
      yield* TestClock.adjust("1 hour");
      assert.deepEqual(new Set(states), new Set(["retry"]));
      assert.deepEqual(
        starts.slice(0, 15),
        [0, 1, 3, 5, 8, 11, 14, 24, 44, 84, 164, 324, 624, 924, 1224]
      );
    }).pipe(Effect.scoped)
  );
});

test("a tick during the retries starts no second run", async () => {
  await onClock(
    Effect.gen(function* overlap() {
      const { run, started, starts } = yield* watched;
      const finish = yield* Deferred.make<true>();
      const slow = started.pipe(Effect.andThen(Deferred.await(finish)));
      yield* run(started.pipe(Effect.andThen(Effect.fail(refused))), slow);
      assert.equal(yield* run(started), "retrying");
      yield* TestClock.adjust("15 minutes");
      assert.equal(yield* run(started), "retrying");
      assert.deepEqual(starts, [0, 1]);
      yield* Deferred.succeed(finish, true);
      yield* TestClock.adjust("1 second");
      assert.equal(yield* run(started), "ready");
    }).pipe(Effect.scoped)
  );
});

test("closing the worker ends the retries", async () => {
  await onClock(
    Effect.gen(function* close() {
      const starts = yield* Effect.scoped(
        Effect.gen(function* open() {
          const seen = yield* watched;
          yield* seen.run(
            seen.started.pipe(Effect.andThen(Effect.fail(refused)))
          );
          return seen.starts;
        })
      );
      yield* TestClock.adjust("1 hour");
      assert.deepEqual(starts, [0]);
    })
  );
});

const passing: [string, Cause.Cause<unknown>][] = [
  ["refused connection", Cause.fail(refused)],
  [
    "server shutting down",
    Cause.fail(failure(new SqlError.UnknownError(details))),
  ],
  ["lock timeout", Cause.fail(failure(new SqlError.LockTimeoutError(details)))],
  ["deadlock", Cause.fail(failure(new SqlError.DeadlockError(details)))],
  ["connection deadline", Cause.fail(new Cause.TimeoutError())],
  [
    "connection lost before the rollback",
    Cause.combine(Cause.fail(refused), Cause.die(refused)),
  ],
];
const lasting: [string, Cause.Cause<unknown>][] = [
  ["lost generation", Cause.fail(new LeaseLost())],
  [
    "refused login",
    Cause.fail(failure(new SqlError.AuthenticationError(details))),
  ],
  [
    "missing grant",
    Cause.fail(failure(new SqlError.AuthorizationError(details))),
  ],
  ["missing table", Cause.fail(failure(new SqlError.SqlSyntaxError(details)))],
  ["Ledger's refusal", Cause.fail(new LedgerError({ reason: "incomplete" }))],
  ["programming error", Cause.die(new Error("private detail"))],
  [
    "lost generation and connection",
    Cause.combine(Cause.fail(new LeaseLost()), Cause.die(refused)),
  ],
];

test.each([
  ...passing.map(([name, cause]) => ({ name, cause, tries: 2 })),
  ...lasting.map(([name, cause]) => ({ name, cause, tries: 1 })),
])("$name: $tries tries within two seconds", async ({ cause, tries }) => {
  await onClock(
    Effect.gen(function* classify() {
      const { run, started, starts, states } = yield* watched;
      yield* run(started.pipe(Effect.andThen(Effect.failCause(cause))));
      assert.equal(states.includes("ready"), false);
      yield* TestClock.adjust("2 seconds");
      assert.equal(starts.length, tries);
      assert.equal(yield* run(started), tries === 1 ? "ready" : "retrying");
    }).pipe(Effect.scoped)
  );
});
