// How many requests the pool sends its secret store, counted. 1Password
// allows a Business account 50,000 a day and a Teams account 5,000, shared
// with everything else the company runs, so each bound here is fixed.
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

const minute = 60_000;
const hour = 60 * minute;
const dailyBound = 5000;

const started = (accounts: readonly string[]) =>
  Effect.gen(function* start() {
    const store = countingStore(accounts);
    const pool = yield* openWriter(accounts, store);
    assert.equal(yield* pool.ready, true);
    assert.deepEqual(yield* pool.inventory, accounts);
    return { store, pool };
  });

test("start reads every record once for readiness and once for the proxy", async () => {
  const counts = await run(
    Effect.gen(function* start() {
      const { store } = yield* started(accountsNamed(20));
      return store.count;
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(counts, { lookups: 1, reads: 40, writes: 0 });
});

test("ten idle minutes with 20 accounts read no record", async () => {
  const counts = await run(
    Effect.gen(function* idle() {
      const { store, pool } = yield* started(accountsNamed(20));
      const before = store.count.reads;
      for (let poll = 1; poll <= 120; poll += 1) {
        yield* pass(5000);
        assert.equal(yield* pool.ready, true);
        if (poll % 12 === 0) {
          yield* pool.inventory;
        }
      }
      return {
        reads: store.count.reads - before,
        lookups: store.count.lookups,
      };
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(counts, { reads: 0, lookups: 2 });
});

test("a request, and five people with live answers, add nothing", async () => {
  const added = await run(
    Effect.gen(function* busy() {
      const accounts = accountsNamed(20);
      const { store, pool } = yield* started(accounts);
      const before = store.total();
      assert.equal(yield* pool.request("account-1"), true);
      const one = store.total() - before;
      const people = accounts.slice(0, 5);
      // Each person asks once a minute and watches an answer all along.
      for (const account of people) {
        assert.equal(yield* pool.request(account), true);
      }
      for (let look = 0; look < 24; look += 1) {
        yield* pass(5000);
        const live = yield* Effect.forEach(people, pool.use, {
          concurrency: 5,
        });
        assert.ok(live.every(Boolean));
      }
      return { one, five: store.total() - before };
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
  assert.deepEqual(added, { one: 0, five: 0 });
});

test("a renewal and a sign-in cost a fixed number of requests", async () => {
  const cost = await run(
    Effect.gen(function* change() {
      const { store, pool } = yield* started(accountsNamed(3));
      let before = store.total();
      const spent = () => {
        const now = store.total();
        const used = now - before;
        before = now;
        return used;
      };
      assert.equal((yield* pool.renew("account-1")).status, 200);
      const renewal = spent();
      assert.equal((yield* pool.signIn("account-2")).status, 200);
      const signIn = spent();
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      const after = spent();
      assert.deepEqual(pool.outcomes, [
        "refresh:applied",
        "refresh:applied",
        "account.sign_in:applied",
      ]);
      return { renewal, signIn, after };
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
  // Each swap: compare, create, read and delete the old item, read it back.
  assert.deepEqual(cost, { renewal: 10, signIn: 6, after: 2 });
});

const wholeDay = (count: number) =>
  Effect.gen(function* day() {
    const accounts = accountsNamed(count);
    const { store, pool } = yield* started(accounts);
    // Tokens live eight hours and renew two hours early. The store's worker
    // looks its vault up every ten minutes, so no step may be longer.
    for (let step = 1; step <= 288; step += 1) {
      yield* pass(5 * minute);
      assert.equal(yield* pool.ready, true);
      if (step % 9 !== 0) {
        continue;
      }
      if (step % 72 === 0) {
        for (const account of accounts) {
          assert.equal((yield* pool.renew(account)).status, 200);
        }
      }
      assert.deepEqual(yield* pool.inventory, accounts);
      if (step % 36 === 0) {
        for (const account of accounts.slice(0, 5)) {
          assert.equal(yield* pool.request(account), true);
        }
      }
    }
    return store.total();
  }).pipe(Effect.scoped, Effect.provide(TestClock.layer()));

// The figures TEAM.md gives. Change both together.
test.each([
  { accounts: 3, bound: 367 },
  { accounts: 10, bound: 885 },
  { accounts: 20, bound: 1625 },
])(
  "a whole working day with $accounts accounts takes at most $bound requests",
  async ({ accounts, bound }) => {
    const total = await run(wholeDay(accounts));
    assert.ok(total > 0 && total <= bound, `${total} requests`);
    // 1Password does not say how many requests it counts for one call. Three
    // each still stay under a tenth of what a Business account may send.
    assert.ok(total * 3 < dailyBound, `${total * 3} requests`);
  }
);

test("a replacement reads every record again and trusts nothing older", async () => {
  const reads = await run(
    Effect.gen(function* replace() {
      const accounts = accountsNamed(20);
      const { store } = yield* started(accounts);
      yield* pass(hour / 60);
      const before = store.count.reads;
      const next = yield* openWriter(accounts, store);
      assert.equal(yield* next.ready, true);
      assert.deepEqual(yield* next.inventory, accounts);
      return store.count.reads - before;
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
  assert.equal(reads, 40);
});
