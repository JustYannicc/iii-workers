// All accounts of a pool are read together at its start, so they are due again
// together. That round must not hold up a readiness check or a request.
import "iii-effect/private";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import {
  accountsNamed,
  countingStore,
  openWriter,
  pass,
  run,
  sealed,
} from "./vault-store-fixture.ts";

const minute = 60_000;
const accounts = accountsNamed(14);
const [account = ""] = accounts;

type Store = ReturnType<typeof countingStore>;
type Pool = Effect.Success<ReturnType<typeof openWriter>>;

const exercise = async (
  body: (pool: Pool, store: Store) => Effect.Effect<void>
) => {
  await run(
    Effect.gen(function* serve() {
      const store = countingStore(accounts);
      const pool = yield* openWriter(accounts, store);
      assert.equal(yield* pool.ready, true);
      assert.deepEqual(yield* pool.inventory, accounts);
      yield* body(pool, store);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
};

/** Ends without the clock moving: nothing in it waited for the store. */
const atOnce = <A>(look: Effect.Effect<A>) =>
  Effect.gen(function* lookNow() {
    const began = yield* Clock.currentTimeMillis;
    const looking = yield* Effect.forkChild(look, { startImmediately: true });
    yield* waitFor(
      "an answer that waits for no store",
      () => looking.pollUnsafe() !== undefined,
      { within: "5 seconds" }
    );
    assert.equal(yield* Clock.currentTimeMillis, began);
    return yield* Fiber.join(looking);
  });

test.each([400, 1000, 2000])(
  "a round in which every read takes %s ms holds up no check and no request",
  async (ms) => {
    await exercise((pool, store) =>
      Effect.gen(function* round() {
        yield* pass(45 * minute);
        store.slow(ms);
        const before = store.count.reads;
        assert.equal(yield* atOnce(pool.ready), true);
        assert.deepEqual(yield* atOnce(pool.inventory), accounts);
        assert.equal(yield* atOnce(pool.request(account)), true);
        yield* waitFor(
          "every record to be asked for",
          () => store.count.reads === before + accounts.length
        );
        yield* pass(ms);
        // Each was read once, and counts for another 45 minutes.
        yield* pass(44 * minute);
        assert.equal(yield* atOnce(pool.ready), true);
        assert.equal(store.count.reads, before + accounts.length);
      })
    );
  }
);

test("a live answer learns that its record was replaced during a slow read", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* replaceSlowly() {
      const known = pool.mark(store.valueNow(account) ?? "");
      yield* pass(45 * minute);
      store.slow(5000);
      const before = store.count.reads;
      assert.equal(yield* atOnce(pool.use(account)), true);
      yield* waitFor("the due read", () => store.count.reads > before);
      store.rotate(account, sealed(), 1);
      // The read of the old record ends, and has all its steps behind it.
      yield* pass(5000);
      yield* Effect.promise(async () => {
        await setImmediate();
      }).pipe(Effect.repeat({ times: 20 }));
      const { reads } = store.count;
      const asking = yield* Effect.forkChild(pool.ask(account, known), {
        startImmediately: true,
      });
      yield* waitFor("the new read", () => store.count.reads > reads);
      yield* pass(3500);
      // Without the old mark the answer comes only now, and is no 410.
      yield* pass(1500);
      // 410 ends the answer at once. A plain refusal lets it go on for minutes.
      assert.equal((yield* Fiber.join(asking)).status, 410);
    })
  );
});

test("a signed-out account holds up nobody either, and is read once", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* emptied() {
      const marker = `pool-v1.empty.${"0".repeat(64)}`;
      store.rotate(account, marker, 1);
      pool.signedOut.add(account);
      assert.equal(yield* pool.ready, true);
      yield* pass(45 * minute);
      store.slow(1000);
      const before = store.count.reads;
      assert.equal(yield* atOnce(pool.ready), true);
      const reply = yield* atOnce(pool.ask(account, pool.mark(marker)));
      assert.equal(reply.status, 204);
      yield* waitFor(
        "every record to be asked for",
        () => store.count.reads === before + accounts.length
      );
      yield* pass(1000);
      assert.equal(yield* atOnce(pool.ready), true);
      assert.equal(store.count.reads, before + accounts.length);
    })
  );
});

test("a store that hangs closes nothing until the last reads are an hour old", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* hang() {
      yield* pass(45 * minute);
      store.slow(8000);
      store.loseReads();
      for (let look = 0; look < 14; look += 1) {
        assert.equal(yield* atOnce(pool.ready), true, `minute ${45 + look}`);
        yield* pass(minute);
      }
      yield* pass(2 * minute);
      const late = yield* Effect.forkChild(pool.ready, {
        startImmediately: true,
      });
      while (late.pollUnsafe() === undefined) {
        yield* Effect.promise(async () => {
          await setImmediate();
        });
        yield* pass(100);
      }
      assert.equal(yield* Fiber.join(late), false);
    })
  );
});

test("a record replaced while its old one is being read is told at once, and stays read", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* replace() {
      yield* pass(45 * minute);
      store.slow(6000);
      const before = store.count.reads;
      assert.equal(yield* atOnce(pool.use(account)), true);
      yield* waitFor("the due read", () => store.count.reads > before);
      const next = sealed();
      store.rotate(account, next, 1);
      store.slow(0);
      yield* pass(1);
      assert.equal(yield* pool.use(account), false);
      assert.deepEqual(yield* pool.ask(account), { status: 200, body: next });
      const { reads } = store.count;
      // The older read ends now, and says nothing about the new record.
      yield* pass(6000);
      assert.equal(
        (yield* atOnce(pool.ask(account, pool.mark(next)))).status,
        204
      );
      assert.equal(store.count.reads, reads);
    })
  );
});
