import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { quarter } from "ledger/contracts";
import { afterEach, test, vi } from "vitest";

import { coverage } from "../src/team/usage-coverage.ts";
import { completed, provisional } from "../src/team/usage-turn.ts";
import { directory, end, start, usage, writer } from "./team-usage-writer.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const delivery = () =>
  Effect.runSync(
    provisional(
      { id: randomUUID(), provider: "lab", model: "other", peakStreams: 1 },
      "alpha",
      start,
      0
    )
  );

const database = (sample: Effect.Effect<number>) =>
  sqlLayer({ dialect: "postgres" }).pipe(
    Layer.provide(
      testLayer({
        intercept: ({ functionId, payload }) => {
          assert.equal(functionId, "database::query");
          assert.match(JSON.stringify(payload), /clock_timestamp/u);
          return sample.pipe(
            Effect.map((millis) => ({
              columns: [{ name: "millis", type: "float8" }],
              rows: [{ millis }],
              row_count: 1,
              truncated: false,
            }))
          );
        },
      })
    )
  );

test("coverage and the populated cell are visible before the clock answers", async () => {
  const history = coverage(start);
  const row = delivery();
  const reading = Deferred.makeUnsafe<undefined>();
  const db = database(
    Deferred.succeed(reading, undefined).pipe(Effect.andThen(Effect.never))
  );
  await Effect.runPromise(
    Effect.gen(function* timeout() {
      const callback = yield* Effect.forkChild(
        history.reserve(row, "third", directory)
      );
      yield* Deferred.await(reading);
      history.observe(start + quarter);
      assert.equal(history.confirming(start + quarter), false);
      const sealed = history.candidate();
      assert.deepEqual(sealed?.deliveries, [row.deliveryId]);
      assert.equal(sealed.certificate.segments, false);
      yield* TestClock.adjust(100);
      yield* Fiber.join(callback);
      assert.deepEqual(history.candidate(), sealed);
    }).pipe(Effect.provide(Layer.merge(db, TestClock.layer())))
  );
});

test.each([start - 1, start + quarter - 1, start + quarter])(
  "an ambiguous admission sample at %i cannot bind a third owner",
  async (sample) => {
    const pool = writer();
    await pool.add(start, "first");
    await pool.add(start, "second");
    const row = delivery();
    await Effect.runPromise(
      pool.history
        .reserve(row, "third", directory)
        .pipe(Effect.provide(database(Effect.succeed(sample))))
    );
    await pool.settle(
      Effect.runSync(completed(row, "ok", true, usage)),
      "third"
    );
    pool.history.observe(end);
    const result = pool.history.candidate();
    assert.equal(result?.deliveries.length, 3);
    assert.equal(result.certificate.poolSafe, false);
    assert.equal(result.certificate.segments, false);
    assert.equal(pool.close().poolDaySafe, false);
  }
);

test("a repeated callback cannot cover another reservation or a duplicate ID", async () => {
  const history = coverage(start);
  const row = delivery();
  const first = history.reserve(row, "one");
  const duplicate = history.reserve(
    { ...row, deliveryId: row.deliveryId.toUpperCase() },
    "two"
  );
  const db = database(Effect.succeed(start));
  await Effect.runPromise(
    first.pipe(Effect.andThen(first), Effect.provide(db))
  );
  history.observe(start + quarter);
  assert.equal(history.candidate(), undefined);
  await Effect.runPromise(duplicate.pipe(Effect.provide(db)));
  assert.equal(history.candidate(), undefined);
});

test("a callback after the cursor moves cannot observe time for a later quarter", async () => {
  const history = coverage(start);
  const callback = history.reserve(delivery(), "one");
  history.observe(start + quarter);
  history.advance();
  await Effect.runPromise(
    callback.pipe(Effect.provide(database(Effect.succeed(end))))
  );
  assert.equal(history.candidate(), undefined);
});

test("a ready denial flushed before its callback covers the frozen cell once", async () => {
  const history = coverage(start);
  const row = delivery();
  const callback = history.reserve(row, "one");
  history.observe(start + quarter);
  assert.equal(history.confirming(start + quarter), true);
  await Effect.runPromise(
    callback.pipe(Effect.provide(database(Effect.succeed(start))))
  );
  assert.equal(history.confirming(start + quarter), false);
  const result = history.candidate();
  assert.deepEqual(result?.deliveries, [row.deliveryId]);
  assert.equal(result.certificate.segments, false);
  assert.equal(result.certificate.poolSafe, false);
});

test("cancelling a reservation twice or confirming it late cannot consume another marker", async () => {
  const history = coverage(start);
  const callbacks: (() => void)[] = [];
  const aborted = history.reserve(delivery(), "one", directory, (release) => {
    callbacks.push(release);
  });
  const [release] = callbacks;
  assert.ok(release);
  release();
  release();
  const row = delivery();
  const confirm = history.reserve(row, "two");
  const db = database(Effect.succeed(start));
  await Effect.runPromise(aborted.pipe(Effect.provide(db)));
  history.observe(start + quarter);
  assert.equal(history.candidate(), undefined);
  await Effect.runPromise(confirm.pipe(Effect.provide(db)));
  assert.deepEqual(history.candidate()?.deliveries, [row.deliveryId]);
});

test("a retried duplicate identity cannot clear a pending marker", async () => {
  const history = coverage(start);
  const row = delivery();
  const db = database(Effect.succeed(start));
  await Effect.runPromise(history.reserve(row, "one").pipe(Effect.provide(db)));
  const hooks: (() => void)[] = [];
  const duplicate = history.reserve(row, "two", directory, (release) => {
    hooks.push(release);
  });
  assert.ok(Effect.isEffect(duplicate));
  const [retry] = hooks;
  assert.ok(retry);
  retry();
  history.observe(start + quarter);
  assert.equal(history.candidate(), undefined);
});
