import assert from "node:assert/strict";

import { Clock, Context, Effect, Fiber, Layer } from "effect";
import { SqlError } from "effect/sql";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { tickDatabase } from "../src/database.ts";

class Session extends Context.Service<Session, number>()(
  "test/maintenance-session"
) {}

const offline = new SqlError.SqlError({
  reason: new SqlError.ConnectionError({
    operation: "connect",
    cause: new Error("offline"),
  }),
});

test.each([5000, 10_000, 18_000])(
  "one maintenance tick opens a fresh session through a %i ms pause",
  async (pauseMs) => {
    await Effect.runPromise(
      Effect.gen(function* scheduled() {
        const starts: number[] = [];
        let sweeps = 0;
        const connect = Layer.effect(
          Session,
          Effect.gen(function* open() {
            const now = yield* Clock.currentTimeMillis;
            starts.push(now);
            const left = Math.max(0, pauseMs - now);
            yield* Effect.sleep(Math.min(left, 5000));
            if (left >= 5000) {
              return yield* offline;
            }
            return starts.length;
          })
        );
        const run = Session.use(() =>
          Effect.sync(() => {
            sweeps += 1;
          })
        ).pipe(Effect.provide(tickDatabase(connect)));
        const pending = yield* Effect.forkChild(Effect.isSuccess(run), {
          startImmediately: true,
        });
        yield* TestClock.adjust(16_000);
        assert.equal(yield* Fiber.join(pending), pauseMs <= 10_000);
        assert.deepEqual(
          starts,
          pauseMs === 18_000 ? [0, 5250, 10_500] : [0, 5250]
        );
        assert.equal(sweeps, pauseMs === 18_000 ? 0 : 1);
        if (pauseMs === 18_000) {
          yield* TestClock.adjust(900_000 - 16_000);
          yield* run;
          assert.equal(sweeps, 1);
          assert.equal(starts.at(-1), 900_000);
        }
      }).pipe(Effect.provide(TestClock.layer()))
    );
  }
);

test("the acquisition deadline interrupts a stuck connection", async () => {
  await Effect.runPromise(
    Effect.gen(function* timeout() {
      const connect = Layer.effect(Session, Effect.never);
      const pending = yield* Effect.forkChild(
        Effect.isFailure(Session.pipe(Effect.provide(tickDatabase(connect)))),
        { startImmediately: true }
      );
      yield* TestClock.adjust(15_999);
      assert.equal(pending.pollUnsafe(), undefined);
      yield* TestClock.adjust(1);
      assert.ok(yield* Fiber.join(pending));
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test.each([false, true])(
  "the operation never retries after connecting or a login denial (denied=%s)",
  async (denied) => {
    const rejected = new SqlError.SqlError({
      reason: new SqlError.AuthenticationError({
        operation: "connect",
        cause: new Error("denied"),
      }),
    });
    let attempts = 0;
    let runs = 0;
    const connect = Layer.effect(
      Session,
      Effect.suspend(() => {
        attempts += 1;
        return denied ? Effect.fail(rejected) : Effect.succeed(attempts);
      })
    );
    const failed = await Effect.runPromise(
      Session.use(() => {
        runs += 1;
        return Effect.fail(offline);
      }).pipe(Effect.provide(tickDatabase(connect)), Effect.flip)
    );
    assert.equal(failed, denied ? rejected : offline);
    assert.equal(attempts, 1);
    assert.equal(runs, denied ? 0 : 1);
  }
);
