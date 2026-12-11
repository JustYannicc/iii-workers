/* oxlint-disable no-await-in-loop -- node:test runs these cases one after another on purpose. */
// RateLimiterStore on an in-memory state worker: Effect's own RateLimiter suite on TestClock, a
// limit shared exactly by two workers, the bound on lost races, and error mapping.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Duration, Effect, Exit, Layer, Option, Schema } from "effect";
import { RateLimiter } from "effect/persistence";
import { TestClock } from "effect/testing";
import { CallFailed, memoryState } from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";

import { layer } from "../src/rate-limiter-store.ts";
import type { Options } from "../src/rate-limiter-store.ts";
import { landLate, loseAnswer } from "./support/lost-answer.ts";
import { testWorker } from "./support/test-worker.ts";

const SCOPE = "limits";

const limiterOn = (state: Layer.Layer<IIIWorker>, options?: Partial<Options>) =>
  RateLimiter.layer.pipe(
    Layer.provideMerge(layer({ scope: SCOPE, ...options })),
    Layer.provide(state)
  );

/** The limiter on `state`, with the TestClock its windows are measured by. */
const limiterOnTestClock = (state: Layer.Layer<IIIWorker>) =>
  limiterOn(state).pipe(Layer.provideMerge(TestClock.layer()));

const inMemory = (state: MemoryState = memoryState()) => testWorker({ state });

type Limited = RateLimiter.RateLimiter | RateLimiter.RateLimiterStore;

// Each case gets a fresh state worker and a TestClock at 0.
const timed = async (
  name: string,
  body: Effect.Effect<void, unknown, Limited>
) => {
  await test(name, async () => {
    await Effect.runPromise(
      body.pipe(Effect.provide(limiterOnTestClock(inMemory())))
    );
  });
};

const exceeded = (error: RateLimiter.RateLimiterError) =>
  error.reason._tag === "RateLimitExceeded"
    ? error.reason
    : assert.fail("expected RateLimitExceeded");

const storeFailure = (
  exit: Exit.Exit<unknown, RateLimiter.RateLimiterError>
) => {
  const error = Exit.isFailure(exit)
    ? Cause.findErrorOption(exit.cause)
    : Option.none();
  return Option.isSome(error) &&
    error.value.reason._tag === "RateLimitStoreError"
    ? error.value.reason
    : assert.fail("expected RateLimitStoreError");
};

const tag = Effect.match({
  onFailure: (error: RateLimiter.RateLimiterError) => error.reason._tag,
  onSuccess: (result: RateLimiter.ConsumeResult) => result.remaining,
});

const bucket = (key: string, onExceeded?: "fail" | "delay") =>
  ({
    algorithm: "token-bucket",
    key,
    limit: 5,
    onExceeded,
    window: "5 minutes",
  }) as const;

const timing = (results: readonly RateLimiter.ConsumeResult[]) =>
  results.map((r) => ({
    delay: Duration.toMillis(r.delay),
    remaining: r.remaining,
    resetAfter: Duration.toMillis(r.resetAfter),
  }));

// Ported from effect 4.2.0 test/persistence/RateLimiterTest.ts. Exact where Redis needed
// `approximately`: this store takes time from the Clock, so TestClock drives it.
for (const [tokens, expected] of [
  [1, [0, "RateLimitExceeded", "RateLimitExceeded"]],
  [0.75, [0.25, "RateLimitExceeded", "RateLimitExceeded"]],
] as const) {
  await timed(
    `fixed window keeps remaining capacity and rejects excess at cost ${tokens}`,
    Effect.gen(function* fixedCost() {
      const limiter = yield* RateLimiter.make;
      const opts = {
        algorithm: "fixed-window",
        key: `fw-${tokens}`,
        limit: 1,
        tokens,
        window: "1 minute",
      } as const;
      const results = yield* Effect.forEach([0, 1, 2], () =>
        tag(limiter.consume(opts))
      );
      assert.deepEqual(results, [...expected]);
      assert.equal(
        (yield* limiter.consume({ ...opts, tokens: 0 })).remaining,
        expected[0]
      );
    })
  );
}

await timed(
  "fixed window keeps fractional delay reservations",
  Effect.gen(function* fixedDelay() {
    const limiter = yield* RateLimiter.make;
    const results = yield* Effect.forEach([0, 1, 2], () =>
      limiter.consume({
        algorithm: "fixed-window",
        key: "fw-delay",
        limit: 1,
        onExceeded: "delay",
        tokens: 0.75,
        window: "1 minute",
      })
    );
    assert.deepEqual(
      results.map((r) => Duration.toMillis(r.delay)),
      [0, 0, 60_000]
    );
    assert.deepEqual(
      results.map((r) => r.remaining),
      [0.25, -0.5, -1.25]
    );
  })
);

await timed(
  "fixed window caps a zero limit and leaves an undefined limit uncapped",
  Effect.gen(function* fixedZero() {
    const store = yield* RateLimiter.RateLimiterStore;
    const opts = {
      key: "fw-zero",
      limit: 0,
      refillRate: Duration.minutes(1),
      tokens: 1,
    };
    assert.deepEqual(yield* store.fixedWindow(opts), [1, 0]);
    assert.deepEqual(yield* store.fixedWindow(opts), [1, 0]);
    assert.deepEqual(
      yield* store.fixedWindow({
        ...opts,
        key: "fw-undefined",
        limit: undefined,
      }),
      [1, 60_000]
    );
  })
);

await timed(
  "fixed window fail mode keeps one full-window lifetime",
  Effect.gen(function* fixedLifetime() {
    const limiter = yield* RateLimiter.make;
    const consume = limiter.consume({
      algorithm: "fixed-window",
      key: "fw-life",
      limit: 5,
      onExceeded: "fail",
      window: "1 minute",
    });
    const results = yield* Effect.forEach([0, 1, 2, 3, 4], () => consume);
    const error = exceeded(yield* Effect.flip(consume));
    assert.deepEqual(
      results.map((r) => [r.remaining, Duration.toMillis(r.resetAfter)]),
      [
        [4, 60_000],
        [3, 60_000],
        [2, 60_000],
        [1, 60_000],
        [0, 60_000],
      ]
    );
    assert.equal(Duration.toMillis(error.retryAfter), 60_000);
  })
);

for (const onExceeded of ["fail", "delay"] as const) {
  for (const [elapsed, tokens, wait, resetAfter] of [
    [59_000, 1, 1000, 301_000],
    [59_500, 1, 500, 300_500],
    [59_000, 2, 61_000, 361_000],
    [119_000, 2, 1000, 301_000],
  ] as const) {
    await timed(
      `token bucket ${onExceeded}: ${tokens} tokens after ${elapsed}ms waits ${wait}ms`,
      Effect.gen(function* bucketTiming() {
        const limiter = yield* RateLimiter.make;
        const opts = bucket(
          `tb-${onExceeded}-${elapsed}-${tokens}`,
          onExceeded
        );
        yield* limiter.consume({ ...opts, tokens: 5 });
        yield* TestClock.adjust(elapsed);
        if (onExceeded === "fail") {
          const error = exceeded(
            yield* Effect.flip(limiter.consume({ ...opts, tokens }))
          );
          assert.deepEqual(
            [Duration.toMillis(error.retryAfter), error.remaining],
            [wait, 0]
          );
        } else {
          const result = yield* limiter.consume({ ...opts, tokens });
          assert.deepEqual(timing([result]), [
            {
              delay: wait,
              remaining: Math.floor(elapsed / 60_000) - tokens,
              resetAfter,
            },
          ]);
        }
      })
    );
  }

  await timed(
    `token bucket ${onExceeded}: resetAfter counts elapsed time`,
    Effect.gen(function* bucketReset() {
      const limiter = yield* RateLimiter.make;
      const opts = bucket(`tb-allowed-${onExceeded}`, onExceeded);
      assert.equal(
        Duration.toMillis(
          (yield* limiter.consume({ ...opts, tokens: 4 })).resetAfter
        ),
        240_000
      );
      yield* TestClock.adjust("59 seconds");
      assert.deepEqual(timing([yield* limiter.consume(opts)]), [
        { delay: 0, remaining: 0, resetAfter: 241_000 },
      ]);
      yield* TestClock.adjust("241 seconds");
      assert.deepEqual(
        timing([yield* limiter.consume({ ...opts, tokens: 0 })]),
        [{ delay: 0, remaining: 5, resetAfter: 0 }]
      );
    })
  );

  for (const [tokens, idle] of [
    [1, "61 seconds"],
    [5, "359 seconds"],
  ] as const) {
    await timed(
      `token bucket ${onExceeded}: restarts the refill interval after ${idle} idle`,
      Effect.gen(function* bucketIdle() {
        const limiter = yield* RateLimiter.make;
        const opts = bucket(`tb-idle-${onExceeded}-${tokens}`, onExceeded);
        yield* limiter.consume({ ...opts, tokens });
        yield* TestClock.adjust(idle);
        assert.deepEqual(
          timing([yield* limiter.consume({ ...opts, tokens })]),
          [{ delay: 0, remaining: 5 - tokens, resetAfter: tokens * 60_000 }]
        );
        const excess = limiter.consume({ ...opts, tokens: 6 - tokens });
        if (onExceeded === "fail") {
          assert.equal(
            Duration.toMillis(exceeded(yield* Effect.flip(excess)).retryAfter),
            60_000
          );
        } else {
          assert.deepEqual(timing([yield* excess]), [
            { delay: 60_000, remaining: -1, resetAfter: 360_000 },
          ]);
        }
      })
    );
  }

  await timed(
    `token bucket ${onExceeded}: fractional costs reset at the next whole-token refill`,
    Effect.gen(function* bucketFractionReset() {
      const limiter = yield* RateLimiter.make;
      const opts = bucket(`tb-fraction-reset-${onExceeded}`, onExceeded);
      const initial = yield* limiter.consume({ ...opts, tokens: 0.5 });
      yield* TestClock.adjust("45 seconds");
      const partial = yield* limiter.consume({ ...opts, tokens: 0 });
      yield* TestClock.adjust("15 seconds");
      const full = yield* limiter.consume({ ...opts, tokens: 0 });
      assert.equal(full.remaining, 5);
      assert.deepEqual(
        [initial, partial, full].map((r) => Duration.toMillis(r.resetAfter)),
        [60_000, 15_000, 0]
      );
    })
  );
}

await timed(
  "token bucket restarts the interval after a zero-token call",
  Effect.gen(function* bucketZero() {
    const limiter = yield* RateLimiter.make;
    const opts = bucket("tb-zero");
    assert.deepEqual(timing([yield* limiter.consume({ ...opts, tokens: 0 })]), [
      { delay: 0, remaining: 5, resetAfter: 0 },
    ]);
    yield* TestClock.adjust("30 seconds");
    assert.deepEqual(timing([yield* limiter.consume(opts)]), [
      { delay: 0, remaining: 4, resetAfter: 60_000 },
    ]);
  })
);

for (const allowOverflow of [false, true]) {
  await timed(
    `token bucket keeps signed fractional counts with allowOverflow=${allowOverflow}`,
    Effect.gen(function* bucketSigned() {
      const store = yield* RateLimiter.RateLimiterStore;
      const opts = {
        allowOverflow,
        key: `tb-signed-${allowOverflow}`,
        limit: 5,
        refillRate: Duration.minutes(1),
      };
      const results = [
        yield* store.tokenBucket({ ...opts, tokens: 4.5 }),
        yield* store.tokenBucket({ ...opts, tokens: 1 }),
        yield* store.tokenBucket({ ...opts, tokens: 0 }),
      ];
      assert.deepEqual(results, [
        [0.5, 0],
        [-0.5, 0],
        [allowOverflow ? -0.5 : 0.5, 0],
      ]);
    })
  );
}

await timed(
  "token bucket keeps accumulated fractional balances",
  Effect.gen(function* bucketAccumulate() {
    const limiter = yield* RateLimiter.make;
    const results = yield* Effect.forEach(
      [0.1, 0.1, 0.4, 0.15, 0.15, 0.1],
      (tokens) => limiter.consume({ ...bucket("tb-accumulate"), tokens })
    );
    assert.deepEqual(timing(results), [
      { delay: 0, remaining: 4.9, resetAfter: 60_000 },
      { delay: 0, remaining: 4.800000000000001, resetAfter: 60_000 },
      { delay: 0, remaining: 4.4, resetAfter: 60_000 },
      { delay: 0, remaining: 4.25, resetAfter: 60_000 },
      { delay: 0, remaining: 4.1, resetAfter: 60_000 },
      { delay: 0, remaining: 3.9999999999999996, resetAfter: 120_000 },
    ]);
  })
);

await timed(
  "token bucket rejects a fractional deficit until the whole-token refill",
  Effect.gen(function* bucketDeficit() {
    const limiter = yield* RateLimiter.make;
    const opts = bucket("tb-deficit", "fail");
    yield* limiter.consume({ ...opts, tokens: 4.5 });
    const first = exceeded(yield* Effect.flip(limiter.consume(opts)));
    assert.deepEqual([first.remaining, first.limit], [0, 5]);
    yield* TestClock.adjust("45 seconds");
    const early = exceeded(yield* Effect.flip(limiter.consume(opts)));
    yield* TestClock.adjust(14_999);
    const late = exceeded(yield* Effect.flip(limiter.consume(opts)));
    yield* TestClock.adjust(1);
    const allowed = yield* limiter.consume(opts);
    assert.deepEqual(
      [early, late].map((e) => Duration.toMillis(e.retryAfter)),
      [15_000, 1]
    );
    assert.deepEqual(
      [allowed.remaining, Duration.toMillis(allowed.delay)],
      [0.5, 0]
    );
  })
);

await timed(
  "token bucket delay reservations wait for enough whole-token refills",
  Effect.gen(function* bucketReservations() {
    const limiter = yield* RateLimiter.make;
    const opts = bucket("tb-reservations", "delay");
    yield* limiter.consume({ ...opts, tokens: 4.5 });
    yield* TestClock.adjust("45 seconds");
    const first = yield* limiter.consume(opts);
    const second = yield* limiter.consume({ ...opts, tokens: 1.25 });
    yield* TestClock.adjust(74_999);
    const before = yield* limiter.consume({ ...opts, tokens: 0 });
    yield* TestClock.adjust(1);
    const available = yield* limiter.consume({ ...opts, tokens: 0 });
    assert.deepEqual(timing([first, second, before, available]), [
      { delay: 15_000, remaining: -0.5, resetAfter: 315_000 },
      { delay: 75_000, remaining: -1.75, resetAfter: 375_000 },
      { delay: 1, remaining: -0.75, resetAfter: 300_001 },
      { delay: 0, remaining: 0.25, resetAfter: 300_000 },
    ]);
  })
);

await timed(
  "token bucket keeps fractional elapsed milliseconds",
  Effect.gen(function* bucketElapsed() {
    const store = yield* RateLimiter.RateLimiterStore;
    const opts = {
      allowOverflow: true,
      key: "tb-elapsed",
      limit: 3,
      refillRate: Duration.millis(1000 / 3),
    };
    assert.deepEqual(yield* store.tokenBucket({ ...opts, tokens: 3 }), [0, 0]);
    yield* TestClock.adjust(500);
    const [remaining, elapsed] = yield* store.tokenBucket({
      ...opts,
      tokens: 1,
    });
    assert.equal(remaining, 0);
    assert.ok(Math.abs(elapsed - 1000 / 6) < 1e-6);
  })
);

await timed(
  "token bucket failed retries reserve nothing",
  Effect.gen(function* bucketFailedRetries() {
    const limiter = yield* RateLimiter.make;
    const opts = bucket("tb-failed", "fail");
    yield* limiter.consume({ ...opts, tokens: 5 });
    yield* Effect.flip(limiter.consume(opts));
    yield* TestClock.adjust("59 seconds");
    yield* Effect.flip(limiter.consume(opts));
    yield* Effect.flip(limiter.consume(opts));
    yield* TestClock.adjust("1 second");
    assert.deepEqual(timing([yield* limiter.consume(opts)]), [
      { delay: 0, remaining: 0, resetAfter: 300_000 },
    ]);
  })
);

await timed(
  "token bucket delay reservations keep the partial refill interval",
  Effect.gen(function* bucketPartial() {
    const limiter = yield* RateLimiter.make;
    const opts = bucket("tb-partial", "delay");
    yield* limiter.consume({ ...opts, tokens: 5 });
    yield* TestClock.adjust("59 seconds");
    yield* limiter.consume(opts);
    assert.deepEqual(timing([yield* limiter.consume(opts)]), [
      { delay: 61_000, remaining: -2, resetAfter: 361_000 },
    ]);
  })
);

await timed(
  "a key ending in :refill does not refill another key",
  Effect.gen(function* isolation() {
    const limiter = yield* RateLimiter.make;
    const consume = (key: string) =>
      tag(
        limiter.consume({
          algorithm: "token-bucket",
          key,
          limit: 3,
          window: "3 seconds",
        })
      );
    yield* TestClock.adjust("1 hour");
    const drained = yield* Effect.forEach([0, 1, 2, 3], () => consume("iso"));
    const neighbour = [
      yield* consume("iso:refill"),
      yield* consume("iso:refill"),
    ];
    assert.deepEqual(
      { after: yield* consume("iso"), drained, neighbour },
      {
        after: "RateLimitExceeded",
        drained: [2, 1, 0, "RateLimitExceeded"],
        neighbour: [2, 1],
      }
    );
  })
);

await timed(
  "adaptive limiting fails with a store error",
  Effect.gen(function* adaptive() {
    const limiter = yield* RateLimiter.make;
    const exit = yield* Effect.exit(
      limiter.adaptiveConsume({
        fallbackLimit: 10,
        fallbackWindow: Duration.minutes(1),
        key: "a",
        tokens: 1,
      })
    );
    assert.match(storeFailure(exit).message, /not implemented/u);
  })
);

// Beyond Effect's suite.
const burst = (algorithm: "fixed-window" | "token-bucket", n: number) =>
  Effect.gen(function* consumeBurst() {
    const limiter = yield* RateLimiter.make;
    const results = yield* Effect.forEach(
      Array.from({ length: n }),
      () =>
        tag(
          limiter.consume({
            algorithm,
            key: `shared-${algorithm}`,
            limit: 30,
            window: "1 minute",
          })
        ),
      { concurrency: "unbounded" }
    );
    return results.filter((r) => typeof r === "number").length;
  });

await test("two workers over one state worker share a limit of 30 exactly", async () => {
  const shared = memoryState();
  // Each on a clock that stands still: a token bucket refills one token every 2 s, which a slow
  // burst would reach in real time.
  const worker = () =>
    limiterOn(inMemory(shared)).pipe(Layer.provide(TestClock.layer()));
  const run = async (algorithm: "fixed-window" | "token-bucket") =>
    await Effect.runPromise(
      burst(algorithm, 25).pipe(Effect.provide(worker()))
    );
  for (const algorithm of ["fixed-window", "token-bucket"] as const) {
    const admitted = await Promise.all([run(algorithm), run(algorithm)]);
    assert.equal(
      admitted[0] + admitted[1],
      30,
      `${algorithm}: ${admitted.join(" + ")}`
    );
  }
});

const readSlot = Schema.decodeUnknownSync(
  Schema.Struct({ key: Schema.String, scope: Schema.String })
);

// The in-memory state worker, counting compare-and-sets. `lose` makes every one fail with a valid
// record; `interlope` writes `record` just before the first one, as another worker would.
const countingState = (
  options: { lose?: boolean; interlope?: string } = {}
) => {
  const real = memoryState();
  const seen = { compareAndSets: 0 };
  const state: MemoryState = (functionId, payload) => {
    if (functionId !== stateSwap.id) {
      return real(functionId, payload);
    }
    seen.compareAndSets += 1;
    if (options.lose === true) {
      const current = JSON.stringify({ count: 0, expiresAt: 0 });
      return { value: { current, swapped: false } };
    }
    if (options.interlope !== undefined && seen.compareAndSets === 1) {
      real(stateSwap.id, { ...readSlot(payload), value: options.interlope });
    }
    return real(functionId, payload);
  };
  return { seen, state: testWorker({ state }) };
};

await test("a consume that keeps losing gives up after maxAttempts with a store error", async () => {
  const { seen, state } = countingState({ lose: true });
  const exit = await Effect.runPromiseExit(
    Effect.service(RateLimiter.RateLimiterStore).pipe(
      Effect.flatMap((store) =>
        store.fixedWindow({
          key: "k",
          limit: 5,
          refillRate: Duration.seconds(1),
          tokens: 1,
        })
      ),
      Effect.provide(limiterOn(state, { maxAttempts: 3 }))
    )
  );
  assert.match(
    storeFailure(exit).message,
    /gave up on limits\/fixed\/k after 3 lost/u
  );
  assert.equal(seen.compareAndSets, 3);
});

await test("a maxAttempts that is not a positive whole number is refused when the layer is built", async () => {
  for (const maxAttempts of [0, -1, 2.5, Number.POSITIVE_INFINITY]) {
    const exit = await Effect.runPromiseExit(
      Effect.service(RateLimiter.RateLimiterStore).pipe(
        Effect.provide(limiterOn(inMemory(), { maxAttempts }))
      )
    );
    assert.ok(
      Exit.isFailure(exit) && Cause.hasDies(exit.cause),
      `maxAttempts ${maxAttempts}`
    );
  }
});

// The in-memory state worker answers at once, so concurrent fibers never land between a read and
// its compare-and-set; this writes in between on purpose. The live script races two processes.
await test("a consume that loses a race starts again from the winner's record", async () => {
  const { seen, state } = countingState({
    interlope: JSON.stringify({ count: 29, expiresAt: 60_000 }),
  });
  const results = await Effect.runPromise(
    Effect.service(RateLimiter.RateLimiterStore).pipe(
      Effect.flatMap((store) => {
        const consume = store.fixedWindow({
          key: "k",
          limit: 30,
          refillRate: Duration.seconds(2),
          tokens: 1,
        });
        return Effect.all([consume, consume]);
      }),
      Effect.provide(limiterOnTestClock(state))
    )
  );
  assert.deepEqual(results, [
    [30, 60_000],
    [31, 60_000],
  ]);
  // The lost one and the retry; the rejected second consume writes nothing.
  assert.equal(seen.compareAndSets, 2);
});

// The answer to the compare-and-sets in `turns` is lost after they landed.
const lostAnswers = (state: MemoryState, turns: readonly number[]) => {
  const lost = loseAnswer(stateSwap.id, turns);
  return {
    seen: lost.seen,
    state: testWorker({ intercept: lost.intercept, state }),
  };
};

const fixedWindowOf = (state: MemoryState, key: string) => {
  const found = state(stateGet.id, { key: `fixed/${key}`, scope: SCOPE });
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Struct({ count: Schema.Finite }))
  )(found?.value);
};

await test("a consume whose compare-and-set landed but timed out counts once and succeeds", async () => {
  const state = memoryState();
  const { seen, state: worker } = lostAnswers(state, [1, 2]);
  const results = await Effect.runPromise(
    RateLimiter.make.pipe(
      Effect.flatMap((limiter) => {
        const remaining = (algorithm: "fixed-window" | "token-bucket") =>
          limiter
            .consume({ algorithm, key: "k", limit: 5, window: "1 minute" })
            .pipe(Effect.map((result) => result.remaining));
        return Effect.all([
          remaining("fixed-window"),
          remaining("token-bucket"),
        ]);
      }),
      Effect.provide(limiterOnTestClock(worker))
    )
  );
  assert.deepEqual(results, [4, 4]);
  assert.equal(seen.lost, 2);
  // One compare-and-set each: the lost answer was checked with a read, not sent again.
  assert.equal(seen.calls.filter((id) => id === stateSwap.id).length, 2);
  assert.equal(fixedWindowOf(state, "k").count, 1);
});

const consumeOne = (limiter: RateLimiter.RateLimiter) =>
  limiter.consume({
    algorithm: "fixed-window",
    key: "k",
    limit: 5,
    window: "1 minute",
  });

// Another worker's consume lands on top of ours before our read: ours is still found by its id.
await test("a consume whose answer was lost counts once though another consume wrote on top of it", async () => {
  const state = memoryState();
  const other = RateLimiter.make.pipe(
    Effect.flatMap(consumeOne),
    Effect.provide(limiterOn(inMemory(state))),
    Effect.orDie
  );
  const lost = loseAnswer(stateSwap.id, [1], Effect.asVoid(other));
  const ours = await Effect.runPromise(
    RateLimiter.make.pipe(
      Effect.flatMap(consumeOne),
      Effect.provide(
        limiterOn(testWorker({ intercept: lost.intercept, state }))
      )
    )
  );
  assert.equal(lost.seen.lost, 1);
  assert.equal(ours.remaining, 4);
  assert.equal(fixedWindowOf(state, "k").count, 2);
});

// The compare-and-set lands only after the read-back found nothing: the retry meets our own record.
await test("a consume whose compare-and-set lands after it was read back counts once", async () => {
  const state = memoryState();
  const late = landLate(stateSwap.id, stateGet.id);
  const ours = await Effect.runPromise(
    RateLimiter.make.pipe(
      Effect.flatMap(consumeOne),
      Effect.provide(
        limiterOn(testWorker({ intercept: late.intercept, state }))
      )
    )
  );
  assert.equal(late.seen.lost, 1);
  assert.equal(ours.remaining, 4);
  assert.equal(fixedWindowOf(state, "k").count, 1);
});

// Our consume's answer is lost and `others` consumes write on top before the read-back.
const wide = (limiter: RateLimiter.RateLimiter) =>
  limiter.consume({
    algorithm: "fixed-window",
    key: "k",
    limit: 100,
    window: "1 minute",
  });

const countAfterLostUnder = async (others: number) => {
  const state = memoryState();
  const other = RateLimiter.make.pipe(
    Effect.flatMap((limiter) =>
      Effect.forEach(Array.from({ length: others }), () => wide(limiter), {
        discard: true,
      })
    ),
    Effect.provide(limiterOn(inMemory(state))),
    Effect.orDie
  );
  const lost = loseAnswer(stateSwap.id, [1], other);
  await Effect.runPromise(
    RateLimiter.make.pipe(
      Effect.flatMap(wide),
      Effect.provide(
        limiterOn(testWorker({ intercept: lost.intercept, state }))
      )
    )
  );
  return fixedWindowOf(state, "k").count - others;
};

await test("a lost consume is found under 32 later writes and counted twice under 33", async () => {
  assert.equal(await countAfterLostUnder(32), 1);
  assert.equal(await countAfterLostUnder(33), 2);
});

await test("a consume that changes nothing but who wrote last sends no compare-and-set", async () => {
  const { seen, state } = countingState();
  await Effect.runPromise(
    Effect.service(RateLimiter.RateLimiterStore).pipe(
      Effect.flatMap((store) => {
        const consume = (tokens: number) =>
          store.fixedWindow({
            key: "k",
            limit: 5,
            refillRate: Duration.seconds(1),
            tokens,
          });
        return Effect.andThen(consume(1), consume(0));
      }),
      Effect.provide(limiterOnTestClock(state))
    )
  );
  assert.equal(seen.compareAndSets, 1);
});

await test("a record an earlier version wrote, without ids, still counts on", async () => {
  const state = memoryState();
  state(stateSwap.id, {
    key: "fixed/k",
    scope: SCOPE,
    value: JSON.stringify({ count: 2, expiresAt: 60_000 }),
  });
  const ours = await Effect.runPromise(
    RateLimiter.make.pipe(
      Effect.flatMap(consumeOne),
      Effect.provide(limiterOnTestClock(inMemory(state)))
    )
  );
  assert.equal(ours.remaining, 2);
  assert.equal(fixedWindowOf(state, "k").count, 3);
});

await test("an engine failure is a RateLimitStoreError with the CallFailed as cause", async () => {
  const exit = await Effect.runPromiseExit(
    RateLimiter.make.pipe(
      Effect.flatMap((limiter) =>
        limiter.consume({ key: "k", limit: 1, window: "1 second" })
      ),
      Effect.provide(limiterOn(testWorker({ state: () => {} })))
    )
  );
  const { cause } = storeFailure(exit);
  assert.ok(cause instanceof CallFailed);
  assert.equal(cause.code, "function_not_found");
});
