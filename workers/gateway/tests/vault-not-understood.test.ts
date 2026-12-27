// A store whose worker does not understand the refusal it got. One such answer must not
// close a pool that is well, and a pool whose access was taken away must not go on
// for an hour because nobody knows the words.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import {
  accountsNamed,
  countingStore,
  openWriter,
  pass,
  run,
} from "./vault-store-fixture.ts";

const second = 1000;
const minute = 60 * second;
const accounts = accountsNamed(3);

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
      // The store's worker remembers its vault for ten minutes.
      yield* pass(11 * minute);
      yield* body(pool, store);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
};

// The pool asks its store's worker at most this often.
const step = 15 * second;

/** Readiness again and again. Answers when it ended, if it did. */
const watched = (pool: Pool, ms: number) =>
  Effect.gen(function* watch() {
    let closed: number | undefined;
    for (let at = 0; closed === undefined && at < ms; at += step) {
      if (yield* pool.ready) {
        yield* pass(step);
      } else {
        closed = at;
      }
    }
    return closed;
  });

test("the pool serves on for ten minutes, and closes within fifteen", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* refusedOddly() {
      store.trouble("not_understood");
      const closed = yield* watched(pool, 60 * minute);
      assert.ok(closed !== undefined, "it never closed");
      assert.ok(closed >= 10 * minute, `closed after ${closed} ms`);
      assert.ok(closed <= 15 * minute + 2 * step, `closed after ${closed}`);
      assert.equal(yield* pool.use("account-1"), false);
      // By name for the operator, before and after.
      assert.equal(pool.states.at(-1), "not_understood");
      assert.ok(!pool.states.includes("refused"));
      // It waits for the store, for as long as that takes, and comes back by itself.
      assert.equal(yield* pool.cause, "store");
      yield* watched(pool, 60 * minute);
      yield* pass(3 * 60 * minute);
      assert.equal(yield* pool.cause, "store");
      store.trouble(undefined);
      for (let look = 0; look < 70; look += 1) {
        yield* pool.ready;
        yield* pass(5 * second);
      }
      assert.equal(yield* pool.ready, true);
      assert.equal(pool.states.at(-1), "ok");
    })
  );
});

test("one odd answer closes nothing, nor do two with a good one between them", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* once() {
      for (let time = 0; time < 3; time += 1) {
        store.trouble("not_understood");
        assert.equal(yield* watched(pool, 20 * second), undefined);
        store.trouble(undefined);
        assert.equal(yield* watched(pool, 12 * minute), undefined);
        assert.equal(pool.states.at(-1), "ok");
      }
    })
  );
});

test("an outage after one odd answer still gets its hour", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* thenAway() {
      store.trouble("not_understood");
      assert.equal(yield* watched(pool, 20 * second), undefined);
      store.trouble("unreachable");
      assert.equal(yield* watched(pool, 40 * minute), undefined);
      assert.equal(pool.states.at(-1), "unreachable");
    })
  );
});

test("an outage in between does not start the ten minutes again", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* between() {
      store.trouble("not_understood");
      assert.equal(yield* watched(pool, 2 * minute), undefined);
      store.trouble("unreachable");
      assert.equal(yield* watched(pool, 8 * minute), undefined);
      store.trouble("not_understood");
      const closed = yield* watched(pool, 60 * minute);
      assert.ok(closed !== undefined && closed <= 5 * minute + 2 * step);
    })
  );
});

test("silence alone after it never takes the access away", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* thenSilent() {
      store.trouble("not_understood");
      assert.equal(yield* watched(pool, 20 * second), undefined);
      store.loseStatus();
      assert.equal(yield* watched(pool, 30 * minute), undefined);
    })
  );
});

test("a plain refusal still closes at once, and keeps its name through odd answers", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* plain() {
      store.trouble("auth_failed");
      const closed = yield* watched(pool, 5 * minute);
      assert.ok(closed !== undefined && closed <= 2 * step);
      store.trouble("not_understood");
      yield* watched(pool, 20 * minute);
      yield* pass(20 * minute);
      yield* pool.ready;
      yield* pass(second);
      assert.equal(yield* pool.ready, false);
      assert.equal(pool.states.at(-1), "refused");
    })
  );
});

test("a read that works speaks for the store, whatever its status says, and costs little", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* readable() {
      store.oddStatus();
      const before = store.count.reads;
      assert.equal(yield* watched(pool, 3 * 60 * minute), undefined);
      // One read in ten minutes, beside the ordinary round of three accounts.
      const reads = store.count.reads - before;
      assert.ok(reads <= 18 + 4 * 3 + 2, `${reads} reads`);
      // The access is taken away for good.
      store.trouble("not_understood");
      const closed = yield* watched(pool, 60 * minute);
      assert.ok(closed !== undefined && closed <= 26 * minute, `${closed} ms`);
    })
  );
});

test("a closed pool comes back with the first read that works", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* back() {
      store.oddStatus();
      store.trouble("not_understood");
      assert.ok((yield* watched(pool, 20 * minute)) !== undefined);
      const before = store.count.reads;
      yield* pass(5 * second);
      for (let look = 0; look < 240; look += 1) {
        yield* pool.ready;
        yield* pass(step);
      }
      const tried = store.count.reads - before;
      assert.ok(tried > 0 && tried <= 13, `${tried} reads in an hour`);
      store.trouble(undefined);
      for (let look = 0; look < 65; look += 1) {
        yield* pool.ready;
        yield* pass(5 * second);
      }
      assert.equal(yield* pool.ready, true);
      assert.equal(pool.states.at(-1), "ok");
    })
  );
});

test("one odd answer after a long limit pauses the accounts until the next look only", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* afterLimit() {
      store.trouble("limited");
      assert.equal(yield* watched(pool, 3 * 60 * minute), undefined);
      store.trouble("not_understood");
      const paused = yield* watched(pool, 70 * minute);
      store.trouble(undefined);
      if (paused !== undefined) {
        yield* pass(15 * second);
        yield* pool.ready;
        yield* pass(second);
      }
      assert.equal(yield* pool.ready, true);
      assert.equal(pool.states.at(-1), "ok");
    })
  );
});

test("a first read that brings nothing usable opens the pool for the others, and never ends the wait", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* unusable() {
      store.oddStatus();
      store.trouble("not_understood");
      assert.ok((yield* watched(pool, 20 * minute)) !== undefined);
      for (const broken of accounts.slice(0, 2)) {
        store.editItem(broken, "pool-v2.other");
      }
      store.trouble(undefined);
      let other = 0;
      for (let look = 0; look < 65; look += 1) {
        other = (yield* pool.cause) === "other" ? other + 1 : 0;
        // The supervisor stops a pool after 20 seconds without a cause outside.
        assert.ok(other < 4, `no cause outside for ${other} looks`);
        yield* pass(5 * second);
      }
      assert.equal(yield* pool.use("account-3"), true);
      assert.equal(yield* pool.use("account-1"), false);
    })
  );
});

test("one record with a trouble of its own does not speak for all", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* oneDeleted() {
      store.editItem("account-1", undefined);
      store.oddStatus();
      assert.equal(yield* watched(pool, 60 * minute), undefined);
      assert.equal(yield* pool.use("account-3"), true);
    })
  );
});
