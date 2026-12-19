import assert from "node:assert/strict";

import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { REFRESH_MS } from "../src/limits-read.ts";
import { poolHolder, pollPool } from "../src/limits-reading.ts";
import { OPUS, reading } from "./limits-pool-builders.ts";

/** How long the stand-in management read takes, on the test clock. */
const READ_MS = 4000;

test("a cold read only marks demand: no reading before the timer's next tick, one once that tick's read has finished", async () => {
  await Effect.runPromise(
    Effect.gen(function* timer() {
      const holder = poolHolder();
      let reads = 0;
      // The management read stands in for auth-files and the model lists: it takes READ_MS.
      const read = Effect.gen(function* managementRead() {
        reads += 1;
        yield* Effect.sleep(READ_MS);
        return reading(
          { A: { models: [OPUS] } },
          yield* Clock.currentTimeMillis
        );
      });
      yield* Effect.forkScoped(
        pollPool(holder, { activeMs: 300_000, refreshMs: REFRESH_MS }, read)
      );
      // The timer's first tick has passed with nobody asking: it read nothing.
      yield* TestClock.adjust(0);
      assert.equal(reads, 0);

      // The cold read: it marks that a key asked, and nothing more.
      const askedAt = yield* Clock.currentTimeMillis;
      holder.asked(askedAt);
      assert.equal(reads, 0);
      assert.equal(holder.latest(), undefined);

      // No further caller: nothing is read before the next tick.
      yield* TestClock.adjust(REFRESH_MS - 1);
      assert.equal(reads, 0);
      assert.equal(holder.latest(), undefined);

      // The tick starts the read; there is a reading only once it has finished.
      yield* TestClock.adjust(1);
      assert.equal(reads, 1);
      assert.equal(holder.latest(), undefined);
      yield* TestClock.adjust(READ_MS - 1);
      assert.equal(holder.latest(), undefined);
      yield* TestClock.adjust(1);
      assert.equal(holder.latest()?.observedAt, askedAt + REFRESH_MS + READ_MS);
      assert.equal(reads, 1);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});
