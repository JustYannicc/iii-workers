// How often the Gateway asks the pool whether it is ready, and how long one
// answer keeps it closed or open.
import assert from "node:assert/strict";

import { Clock, Effect, Layer, Logger } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, testLayer } from "iii-effect";
import { test } from "vitest";

import { managedPool, poolReadings, TeamPool } from "../src/team-pool.ts";

interface Question {
  readonly at: number;
  readonly ready: boolean;
}

interface Pool {
  /** Whether the pool is ready when it answers a question asked at this time. */
  readonly ready: (at: number, number: number) => boolean;
  /** How long it takes to answer. */
  readonly tookMs?: number;
  /** Fails instead of answering that it is not ready. */
  readonly fails?: boolean;
  /** What it says when it is not ready. */
  readonly reason?: "busy";
}

/** Asks a made-up pool under a test clock. */
const watching = async (
  { ready, tookMs = 0, fails = false, reason }: Pool,
  body: (now: {
    readonly questions: Question[];
    readonly open: Effect.Effect<boolean>;
    readonly said: string[];
  }) => Effect.Effect<void>
) => {
  const questions: Question[] = [];
  const said: string[] = [];
  let open = 0;
  let most = 0;
  const worker = testLayer({
    name: "gateway",
    intercept: ({ functionId }) =>
      Effect.gen(function* answer() {
        open += 1;
        most = Math.max(most, open);
        const at = yield* Clock.currentTimeMillis;
        const now = ready(at, questions.length);
        questions.push({ at, ready: now });
        yield* Effect.sleep(tookMs);
        return yield* now || !fails
          ? Effect.succeed({
              protocol: 1,
              ready: now,
              ...(!now && reason && { reason }),
            })
          : Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId,
                message: "made up",
              })
            );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            open -= 1;
          })
        )
      ),
  });
  await Effect.gen(function* watch() {
    const pool = yield* TeamPool;
    yield* TestClock.adjust(0);
    yield* body({
      questions,
      said,
      open: pool.current.pipe(
        Effect.map((state) => state.configured && state.ready)
      ),
    });
    assert.equal(most, 1, "one question at a time");
  }).pipe(
    Effect.provide(
      managedPool.pipe(
        Layer.provide(worker),
        Layer.provideMerge(TestClock.layer()),
        Layer.provideMerge(
          Logger.layer([
            Logger.make(({ logLevel }) => {
              said.push(logLevel);
            }),
          ])
        )
      )
    ),
    Effect.runPromise
  );
};

const gaps = (questions: readonly Question[]) =>
  questions.slice(1).map(({ at }, i) => at - (questions[i]?.at ?? 0));
const hour = 3_600_000;

test("a question that falls into a short outage closes the pool for half a second", async () => {
  await watching(
    { ready: (at) => at < 4900 || at >= 5200 },
    ({ questions, open }) =>
      Effect.gen(function* shortOutage() {
        yield* TestClock.adjust(4999);
        assert.equal(yield* open, true);
        yield* TestClock.adjust(1);
        assert.equal(yield* open, false);
        yield* TestClock.adjust(500);
        assert.equal(yield* open, true);
        yield* TestClock.adjust(5000);
        assert.deepEqual(
          questions.map(({ at }) => at),
          [0, 5000, 5500, 10_500]
        );
      })
  );
});

test("150 short outages in a row are each over after half a second", async () => {
  await watching({ ready: (_, number) => number % 2 === 0 }, ({ questions }) =>
    Effect.gen(function* manyOutages() {
      yield* TestClock.adjust(150 * 5500);
      assert.equal(questions.filter(({ ready }) => !ready).length, 150);
      assert.deepEqual(
        gaps(questions),
        Array.from({ length: 300 }, (_, i) => (i % 2 === 0 ? 5000 : 500))
      );
    })
  );
});

test("a pool that stays away for an hour is asked 120 times soon, then every five seconds", async () => {
  await watching({ ready: () => false }, ({ questions, open }) =>
    Effect.gen(function* stayAway() {
      yield* TestClock.adjust(hour);
      const spaces = gaps(questions);
      assert.deepEqual(new Set(spaces.slice(0, 120)), new Set([500]));
      assert.deepEqual(new Set(spaces.slice(120)), new Set([5000]));
      assert.equal(spaces.length, 120 + (hour - 60_000) / 5000);
      assert.equal(yield* open, false);
    })
  );
});

test("a pool that was ready for a day has no more than 120 soon questions", async () => {
  const day = 24 * hour;
  await watching({ ready: (at) => at < day }, ({ questions }) =>
    Effect.gen(function* readyThenAway() {
      yield* TestClock.adjust(day + hour);
      const soon = gaps(questions).filter((ms) => ms < 5000).length;
      assert.equal(soon, 120);
    })
  );
});

test("a pool that flickers costs two soon questions for each ready answer, beyond the first 120", async () => {
  await watching({ ready: (_, number) => number % 7 === 0 }, ({ questions }) =>
    Effect.gen(function* flicker() {
      yield* TestClock.adjust(hour);
      const soon = gaps(questions).filter((ms) => ms < 5000).length;
      const ready = questions.filter((question) => question.ready).length;
      assert.ok(soon <= 120 + 2 * ready, `${soon} soon, ${ready} ready`);
      // It is used up, so the bound is what held it back.
      assert.ok(soon >= 2 * ready, `${soon} soon, ${ready} ready`);
      // An answer that it is ready never counts for longer than before.
      for (const [i, ms] of gaps(questions).entries()) {
        if (questions[i]?.ready === true) {
          assert.equal(ms, 5000);
        }
      }
    })
  );
});

test("a slow answer is waited for and then left as much time again", async () => {
  await watching(
    { ready: (_, number) => number > 2, tookMs: 1500 },
    ({ questions }) =>
      Effect.gen(function* slowAnswers() {
        yield* TestClock.adjust(16_000);
        // Ready answers keep the rhythm they had, from question to question.
        assert.deepEqual(
          questions.map(({ at }) => at),
          [0, 3000, 6000, 9000, 14_000]
        );
      })
  );
});

test("ten refused questions in five seconds say one line", async () => {
  await watching(
    { ready: (_, number) => number === 0, fails: true },
    ({ questions, said }) =>
      Effect.gen(function* tenRefusals() {
        yield* TestClock.adjust(5000 + 9 * 500);
        assert.equal(questions.length, 11);
        assert.deepEqual(said, ["Warn"]);
      })
  );
});

test("a pool that is too busy is asked every two seconds, and that uses up no soon question", async () => {
  await watching(
    { ready: (at) => at >= 20_000, reason: "busy", tookMs: 1500 },
    ({ questions, open }) =>
      Effect.gen(function* busy() {
        yield* TestClock.adjust(20_000);
        assert.deepEqual(
          questions.map(({ at }) => at),
          [0, 3500, 7000, 10_500, 14_000, 17_500]
        );
        // It was never ready, so nothing is open.
        assert.equal(yield* open, false);
        yield* TestClock.adjust(2500);
        assert.equal(yield* open, true);
      })
  );
});

test("a ready pool that gets too busy stays open for ten seconds, not longer", async () => {
  await watching(
    { ready: (at) => at < 1000 || at >= 30_000, reason: "busy" },
    ({ open }) =>
      Effect.gen(function* staysOpen() {
        yield* TestClock.adjust(10_000);
        assert.equal(yield* open, true);
        yield* TestClock.adjust(1);
        assert.equal(yield* open, false);
        yield* TestClock.adjust(21_000);
        assert.equal(yield* open, true);
      })
  );
});

test("any other word closes at once, also right after a busy one", () => {
  const second = 1_000_000_000n;
  const readings = poolReadings();
  readings.update(0n, { protocol: 1, ready: true });
  readings.update(second, { protocol: 1, ready: false, reason: "busy" });
  assert.deepEqual(readings.at(second), { configured: true, ready: true });
  readings.update(2n * second, {
    protocol: 1,
    ready: false,
    reason: "starting",
  });
  readings.update(3n * second, { protocol: 1, ready: false, reason: "busy" });
  assert.deepEqual(readings.at(3n * second), {
    configured: true,
    ready: false,
    reason: "busy",
  });
});
