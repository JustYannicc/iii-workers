// The day nothing works. However the store fails, and however many accounts it
// fails for, it must be asked fewer than 5,000 times a day. Each case is
// polled every minute for two hours, longer than any pause between tries.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { recordMarks } from "../src/proxy/vault-marks.ts";
import { readUnlessKnown } from "../src/proxy/vault-records.ts";
import {
  accountsNamed,
  countingStore,
  openWriter,
  pass,
  run,
  sealed,
} from "./vault-store-fixture.ts";

const minute = 60_000;
const hours = 2;
const dailyBound = 5000;
const perDay = (total: number) => (total * 24) / hours;
const accounts = accountsNamed(20);

const failing = async (
  spoil: (store: ReturnType<typeof countingStore>) => void,
  claims = false
) =>
  await run(
    Effect.gen(function* failingDay() {
      const store = countingStore(accounts);
      const pool = yield* openWriter(accounts, store);
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      const before = store.total();
      spoil(store);
      for (let poll = 0; poll < hours * 60; poll += 1) {
        yield* pass(minute);
        yield* pool.ready;
        yield* pool.inventory;
        if (claims) {
          yield* Effect.forEach(accounts, (account) => pool.claim(account), {
            concurrency: 10,
          });
        }
      }
      return { asked: store.total() - before, pool: pool.states.at(-1) };
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );

test.each([
  { trouble: "auth_failed", state: "refused", bound: 100 },
  { trouble: "unreachable", state: "unreachable", bound: 150 },
  { trouble: "not_understood", state: "not_understood", bound: 150 },
  { trouble: "limited", state: "limited", bound: 60 },
] as const)(
  "a store that is $trouble for every account is asked at most $bound times in two hours",
  async ({ trouble, state, bound }) => {
    const { asked, pool } = await failing((store) => {
      store.trouble(trouble);
    });
    assert.ok(asked <= bound, `${asked} requests`);
    assert.equal(pool, state);
  }
);

test("items that all fail while the store's status says ok stay under the bound", async () => {
  const { asked } = await failing((store) => {
    for (const account of accounts) {
      store.editItem(account, undefined);
    }
  });
  assert.ok(perDay(asked) < dailyBound, `${asked} requests`);
});

test("a store whose worker tells no status stays under the bound", async () => {
  const { asked, pool } = await failing((store) => {
    store.loseStatus();
    store.trouble("unreachable");
  });
  assert.ok(perDay(asked) < dailyBound, `${asked} requests`);
  assert.equal(pool, "unreachable");
});

test("a store that takes no writes shows it, and due renewals of all accounts stay under the bound", async () => {
  const { asked, pool } = await failing((store) => {
    store.trouble("no_writes");
  }, true);
  assert.ok(perDay(asked) < dailyBound, `${asked} requests`);
  assert.equal(pool, "read_only");
});

test.each(["deleted", "in another format"])(
  "one record that is %s adds at most 20 requests in two hours",
  async (which) => {
    // The other accounts are read twice, and the vault is looked up.
    const rest = 2 * (accounts.length - 1) + 13;
    const { asked } = await failing((store) => {
      if (which === "deleted") {
        store.editItem("account-1", undefined);
      } else {
        store.rotate("account-1", "pool-v2.other", 1);
      }
    });
    assert.ok(asked - rest <= 20, `${asked - rest} more requests`);
  }
);

// Without the socket, so that the clock alone decides who waits how long.
const slowDay = (
  store: ReturnType<typeof countingStore>,
  ms: number,
  known: boolean
) =>
  Effect.gen(function* slow() {
    const marks = recordMarks(
      randomBytes(32).toString("hex"),
      "counted",
      accounts.length
    );
    const policy = {
      accounts,
      consumer: "pools",
      expectedBackend: "counted",
      marks,
    } as const;
    const read = (account: string) =>
      readUnlessKnown(
        policy,
        account,
        false,
        known ? marks.digest(store.valueNow(account) ?? "") : undefined
        // As the endpoint ends a plain read and a readiness check.
      ).pipe(Effect.timeout(5000), Effect.isSuccess);
    const all = Effect.forEach(accounts, read, { concurrency: 20 });
    if (known) {
      assert.ok((yield* all).every(Boolean));
      yield* pass(46 * minute);
    }
    store.slow(ms);
    const before = store.total();
    const served: number[] = [];
    for (let poll = 0; poll < hours * 60; poll += 1) {
      const reading = yield* Effect.forkChild(all, { startImmediately: true });
      yield* pass(5000);
      served.push((yield* Fiber.join(reading)).filter(Boolean).length);
      yield* pass(55_000);
    }
    return { asked: store.total() - before, served };
  });

// A known record is read beside whoever asks, and has ten seconds. One that
// nobody knows yet is waited for, and the caller leaves after five.
test.each([
  { ms: 8000, known: true, last: 20 },
  { ms: 11_000, known: true, last: 0 },
  { ms: 8000, known: false, last: 0 },
])(
  "a store that takes $ms ms stays under the bound (records known: $known)",
  async ({ ms, known, last }) => {
    const store = countingStore(accounts);
    const { asked, served } = await run(
      slowDay(store, ms, known).pipe(
        Effect.provide(
          Layer.merge(
            testLayer({
              name: "pools",
              intercept: (asking) => store.answer(asking),
            }),
            TestClock.layer()
          )
        )
      )
    );
    assert.ok(perDay(asked) < dailyBound, `${asked} requests`);
    if (known) {
      // Read 46 minutes ago: every account keeps its hour.
      assert.deepEqual(
        served.slice(0, 13),
        Array.from({ length: 13 }, () => 20)
      );
    }
    assert.equal(served.at(-1), last);
  }
);

test("after an outage every account is back within one look at the store", async () => {
  await run(
    Effect.gen(function* recovered() {
      const store = countingStore(accounts);
      const pool = yield* openWriter(accounts, store);
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      store.trouble("unreachable");
      for (let poll = 0; poll < 120; poll += 1) {
        yield* pass(minute);
        yield* pool.ready;
        yield* pool.inventory;
      }
      assert.deepEqual(yield* pool.inventory, []);
      store.trouble(undefined);
      yield* pass(5 * minute);
      yield* pool.ready;
      yield* pool.inventory;
      assert.equal(yield* pool.ready, true);
      assert.deepEqual(yield* pool.inventory, accounts);
      assert.equal(pool.states.at(-1), "ok");
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});

test("a due renewal the store will not take is not sent, and says so", async () => {
  await run(
    Effect.gen(function* unsent() {
      const store = countingStore(accounts);
      const pool = yield* openWriter(accounts, store);
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      store.trouble("no_writes");
      const reply = yield* pool.claim("account-1", sealed());
      assert.equal(reply.status, 409);
      assert.equal(reply.body, '{"status":"not_rotated","reason":"not_sent"}');
      assert.equal(pool.blocked.size, 0);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});

test("a store that comes and goes with every look stays under the bound", async () => {
  const asked = await run(
    Effect.gen(function* flapping() {
      const store = countingStore(accounts);
      const pool = yield* openWriter(accounts, store);
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      const before = store.total();
      let looks = pool.states.length;
      let refusing = false;
      for (let poll = 0; poll < 240; poll += 1) {
        if (pool.states.length > looks) {
          looks = pool.states.length;
          refusing = !refusing;
          store.trouble(refusing ? "auth_failed" : undefined);
        }
        yield* pass(15_000);
        yield* pool.ready;
        yield* pool.inventory;
      }
      return store.total() - before;
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
  assert.ok(asked * 24 < dailyBound, `${asked} requests in an hour`);
});
