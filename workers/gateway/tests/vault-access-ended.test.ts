// The proxy alone knows when the access in a record ends. While the store takes
// no renewals and every access has ended, the pool serves nobody, so it waits
// for its store. In every other case an ended access closes nothing.
import "iii-effect/private";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Effect, Fiber } from "effect";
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
const accounts = accountsNamed(3);
const [first = "", second = "", third = ""] = accounts;

type Store = ReturnType<typeof countingStore>;
type Pool = Effect.Success<ReturnType<typeof openWriter>>;

const exercise = async (
  body: (pool: Pool, store: Store) => Effect.Effect<void>,
  metered: readonly string[] = []
) => {
  await run(
    Effect.gen(function* serve() {
      const all = [...accounts, ...metered];
      const store = countingStore(all);
      for (const account of metered) {
        store.addKey(account);
      }
      const pool = yield* openWriter(all, store, metered);
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      // A new writer is past its start.
      yield* pass(10 * minute);
      yield* body(pool, store);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
};
/** Until the store's word is known. */
const settle = (pool: Pool) =>
  Effect.gen(function* look() {
    yield* pass(15_000);
    yield* pool.ready;
    yield* pass(1000);
    yield* pool.ready;
  });
/** The answer of something that waits for a slow store on the way. */
const whileTimePasses = <A>(work: Effect.Effect<A>) =>
  Effect.gen(function* passTime() {
    const working = yield* Effect.forkChild(work, { startImmediately: true });
    for (let step = 0; working.pollUnsafe() === undefined; step += 1) {
      assert.ok(step < 400, "it never ended");
      yield* Effect.promise(async () => {
        await setImmediate();
      }).pipe(Effect.repeat({ times: 5 }));
      if (step % 4 === 3) {
        yield* pass(500);
      }
    }
    return yield* Fiber.join(working);
  });
const endAll = (pool: Pool) => {
  for (const account of accounts) {
    pool.end(account);
  }
};
/** Every access has ended, and the store refused a renewal just now. */
const refuse = (pool: Pool, store: Store) =>
  Effect.gen(function* refuseOne() {
    store.trouble("no_writes");
    assert.notEqual((yield* pool.renew(first)).status, 200);
    endAll(pool);
    assert.equal(yield* pool.cause, "store");
  });

test.each(["limited", "unreachable"] as const)(
  "a store that is %s is the cause once every access has ended, until one is renewed",
  async (trouble) => {
    await exercise((pool, store) =>
      Effect.gen(function* endOneByOne() {
        store.trouble(trouble);
        yield* settle(pool);
        for (const account of accounts) {
          assert.equal(yield* pool.cause, "none", account);
          pool.end(account);
        }
        for (let look = 0; look < 30; look += 1) {
          assert.equal(yield* pool.cause, "store", `minute ${look}`);
          assert.notEqual((yield* pool.renew(first)).status, 200);
          yield* pass(minute);
        }
        store.trouble(undefined);
        let status = 0;
        for (let minutes = 0; status !== 200; minutes += 1) {
          assert.equal(yield* pool.cause, "store", `${minutes} minutes back`);
          assert.ok(minutes <= 66, "it never came back");
          yield* pass(minute);
          ({ status } = yield* pool.renew(second));
        }
        // One is enough, and the others follow at their own pace.
        assert.equal(yield* pool.cause, "none");
        assert.equal(yield* pool.use(second), true);
      })
    );
  }
);

test("a store that takes no writes is the cause for as long as it takes none", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* refuseWrites() {
      store.trouble("no_writes");
      assert.notEqual((yield* pool.renew(first)).status, 200);
      yield* settle(pool);
      assert.equal(pool.states.at(-1), "read_only");
      assert.equal(yield* pool.cause, "none");
      endAll(pool);
      const before = store.total();
      for (let look = 0; look < 48 * 60; look += 1) {
        assert.equal(yield* pool.cause, "store", `minute ${look}`);
        yield* pool.renew(first);
        yield* pass(minute);
      }
      assert.equal(pool.states.at(-1), "read_only");
      const daily = (store.total() - before) / 2;
      assert.ok(daily < 1500, `${daily} requests a day`);
      store.trouble(undefined);
      let status = 0;
      for (let minutes = 0; status !== 200; minutes += 1) {
        assert.ok(minutes <= 66, "it never came back");
        yield* pass(minute);
        ({ status } = yield* pool.renew(first));
      }
      assert.equal(yield* pool.cause, "none");
    })
  );
});

test("a store that is well is never the cause, whoever's access has ended", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* endAtOnce() {
      endAll(pool);
      for (let look = 0; look < 90; look += 1) {
        assert.equal(yield* pool.cause, "none", `minute ${look}`);
        yield* pass(minute);
      }
      // Its worker says nothing, so nobody can put it down to the store.
      store.loseStatus();
      for (let look = 0; look < 30; look += 1) {
        assert.equal(yield* pool.cause, "none", `silent, minute ${look}`);
        yield* pass(minute);
      }
    })
  );
});

test("one account whose access goes on keeps the pool ready, whatever its limits say", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* keepOne() {
      store.trouble("limited");
      yield* settle(pool);
      pool.end(first);
      pool.end(second);
      // The vault never hears of used-up limits: its access is all that counts.
      for (let look = 0; look < 12 * 60; look += 1) {
        assert.equal(yield* pool.cause, "none", `minute ${look}`);
        yield* pass(minute);
      }
      pool.end(third);
      assert.equal(yield* pool.cause, "store");
    })
  );
});

test("a wait for renewals ends within minutes of the store's own ok, renewed or not", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* neverRenew() {
      store.trouble("unreachable");
      yield* settle(pool);
      endAll(pool);
      assert.equal(yield* pool.cause, "store");
      store.trouble(undefined);
      let cause = "store";
      let minutes = 0;
      while (cause === "store" && minutes < 60) {
        yield* pass(minute);
        minutes += 1;
        cause = yield* pool.cause;
      }
      assert.equal(cause, "none");
      assert.ok(minutes <= 17, `${minutes} minutes`);
    })
  );
});

test("a renewal under way doesn't open the pool, and none that hangs on the store", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* lookMeanwhile() {
      // One claim is in the store, and its second write will be refused.
      assert.equal((yield* pool.claim(first)).status, 200);
      pool.busy.add(first);
      assert.equal(yield* pool.cause, "none");
      endAll(pool);
      assert.equal(yield* pool.cause, "none");
      store.trouble("no_writes");
      assert.notEqual((yield* pool.renew(second)).status, 200);
      assert.equal(yield* pool.cause, "store");
      pool.busy.add(second);
      pool.busy.add(third);
      assert.equal(yield* pool.cause, "store");
    })
  );
});

test("an account whose access goes on keeps the pool ready while its own renewal drains it", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* drainOne() {
      pool.end(first);
      pool.end(second);
      store.trouble("no_writes");
      assert.notEqual((yield* pool.renew(first)).status, 200);
      pool.busy.add(third);
      assert.equal(yield* pool.cause, "none");
      // Lost meanwhile, so a person has to sign it in again.
      pool.busy.delete(third);
      pool.blocked.add(third);
      assert.equal(yield* pool.cause, "store");
    })
  );
});

test("a store that refuses writes is still the cause when its worker needs seconds to answer", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* answerSlowly() {
      store.trouble("no_writes");
      assert.notEqual((yield* pool.renew(first)).status, 200);
      endAll(pool);
      store.slow(0, 5000);
      for (let minutes = 0; minutes < 120; minutes += 4) {
        for (const account of accounts) {
          const { status } = yield* whileTimePasses(pool.renew(account));
          assert.notEqual(status, 200);
        }
        const cause = yield* whileTimePasses(pool.cause);
        assert.equal(cause, "store", `minute ${minutes}`);
        yield* pass(4 * minute);
      }
    })
  );
});

test("a store whose worker does not understand it is waited for, before and after it counts as a refusal", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* misunderstand() {
      store.trouble("not_understood");
      yield* settle(pool);
      assert.equal(pool.states.at(-1), "not_understood");
      assert.equal(yield* pool.cause, "none");
      endAll(pool);
      for (let look = 0; look < 4 * 60; look += 1) {
        assert.equal(yield* pool.cause, "store", `look ${look}`);
        if (look === 4 * 5 || look === 4 * 20) {
          // Within ten minutes a record is still vouched for, and then no more.
          assert.equal(yield* pool.use(first), look === 4 * 5);
        }
        yield* pool.inventory;
        yield* pass(15_000);
      }
      store.trouble(undefined);
      let status = 0;
      for (let minutes = 0; status !== 200; minutes += 1) {
        assert.notEqual(yield* pool.cause, "other", `${minutes} minutes back`);
        assert.ok(minutes <= 20, "it never came back");
        yield* pass(minute);
        yield* pool.inventory;
        ({ status } = yield* pool.renew(second));
      }
      assert.equal(yield* pool.cause, "none");
    })
  );
});

test("a new writer is ready for its start, and where nobody waits for the store it stays so", async () => {
  await Promise.all(
    [true, false].map(async (waits) => {
      await run(
        Effect.gen(function* serve() {
          const store = countingStore(accounts);
          const pool = yield* openWriter(accounts, store, [], waits);
          assert.equal(yield* pool.ready, true);
          yield* pool.inventory;
          store.trouble("no_writes");
          endAll(pool);
          const causes: string[] = [];
          for (let look = 0; look < 20; look += 1) {
            yield* pool.renew(first);
            causes.push(yield* pool.cause);
            yield* pass(minute);
          }
          assert.deepEqual(
            causes,
            Array.from({ length: 20 }, (_none, look) =>
              waits && look >= 10 ? "store" : "none"
            )
          );
        }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
      );
    })
  );
});

test("a refused write counts for 45 minutes, and only while the store's worker answers", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* stopTrying() {
      yield* refuse(pool, store);
      // Nobody sends another, so something else stops the renewals by now.
      yield* pass(44 * minute);
      assert.equal(yield* pool.cause, "store");
      yield* pass(2 * minute);
      assert.equal(yield* pool.cause, "none");
    })
  );
  await exercise((pool, store) =>
    Effect.gen(function* fallSilent() {
      yield* refuse(pool, store);
      store.loseStatus();
      yield* pass(16_000);
      yield* pool.ready;
      yield* pass(1000);
      assert.equal(yield* pool.cause, "store");
      let cause = "store";
      for (let look = 0; cause === "store"; look += 1) {
        assert.ok(look < 10, "a worker that says nothing is still believed");
        yield* pass(minute);
        yield* pool.renew(first);
        cause = yield* pool.cause;
      }
      assert.equal(cause, "none");
    })
  );
});

test("an account that is out for a reason of its own is none the store keeps out", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* loseSignIns() {
      store.trouble("limited");
      yield* settle(pool);
      endAll(pool);
      for (const account of accounts) {
        assert.equal(yield* pool.cause, "store", account);
        pool.blocked.add(account);
      }
      // All were lost. Only a person can sign them in again.
      assert.equal(yield* pool.cause, "none");
    })
  );
});

test("an ended access beside a record in doubt is the store's, and nobody's once it is well", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* mix() {
      store.trouble("limited");
      yield* settle(pool);
      pool.end(first);
      pool.end(second);
      store.rotate(third, "x".repeat(64), 1);
      assert.equal(yield* pool.cause, "store");
      store.loseStatus();
      for (let look = 0; look < 30; look += 1) {
        assert.notEqual(yield* pool.cause, "other", `minute ${look}`);
        yield* pass(minute);
      }
    })
  );
});

test("the proxy's word counts only for the record it names", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* replaceRecord() {
      pool.end(first);
      pool.end(second);
      pool.end(third);
      store.rotate(first, "y".repeat(64), 1);
      store.trouble("no_writes");
      assert.notEqual((yield* pool.renew(second)).status, 200);
      // The answer to the proxy is another record, whose access it can't know.
      assert.equal(yield* pool.cause, "none");
      assert.equal(yield* pool.cause, "none");
      pool.end(first);
      assert.equal(yield* pool.cause, "store");
    })
  );
});

test("a metered account doesn't speak for the pool at a limit, and serves where only writes are refused", async () => {
  await exercise(
    (pool, store) =>
      Effect.gen(function* limit() {
        store.trouble("limited");
        yield* settle(pool);
        endAll(pool);
        // Its key is read for every use, and the store answers none.
        assert.equal(yield* pool.cause, "store");
      }),
    ["metered"]
  );
  await exercise(
    (pool, store) =>
      Effect.gen(function* refuseWrites() {
        store.trouble("no_writes");
        assert.notEqual((yield* pool.renew(first)).status, 200);
        endAll(pool);
        assert.equal(yield* pool.cause, "none");
      }),
    ["metered"]
  );
});
