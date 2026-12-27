// When a failed readiness check may be put down to the secret store, so that the
// pool waits for it instead of being stopped.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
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
const accounts = accountsNamed(3);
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
      yield* body(pool, store);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
};
// Looks at a store that is not ok are up to five minutes apart.
const settle = (pool: Pool) =>
  Effect.gen(function* look() {
    yield* pool.ready;
    yield* pass(15_000);
    yield* pool.ready;
  });

test("a store that turns the pool down is the only cause, for as long as it does", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* refuse() {
      yield* pass(46 * minute);
      store.trouble("auth_failed");
      yield* settle(pool);
      for (let hour = 0; hour < 12; hour += 1) {
        assert.equal(yield* pool.cause, "store");
        yield* pass(60 * minute);
      }
      store.trouble(undefined);
      yield* pass(5 * minute);
      yield* pool.ready;
      yield* pass(1000);
      assert.equal(yield* pool.ready, true);
    })
  );
});

test("a store that is away is the cause once the last reads are too old", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* lose() {
      yield* pass(46 * minute);
      store.trouble("unreachable");
      yield* settle(pool);
      assert.equal(yield* pool.ready, true);
      yield* pass(15 * minute);
      assert.equal(yield* pool.cause, "store");
    })
  );
});

/** At its limit until the last reads are 25 hours old. The worker is asked as
 * often as a pool that is watched asks it. */
const outlastLimit = (pool: Pool, store: Store) =>
  Effect.gen(function* outlast() {
    store.trouble("limited");
    for (let step = 0; step < 299; step += 1) {
      yield* pass(5 * minute);
      assert.equal(yield* pool.cause, "none", `${step * 5} minutes`);
    }
    yield* pass(10 * minute);
    yield* settle(pool);
  });

test("a store at its limit is the cause once the last reads are 25 hours old", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* exhaust() {
      yield* outlastLimit(pool, store);
      const before = store.total();
      for (let look = 0; look < 12 * 60; look += 1) {
        assert.equal(yield* pool.cause, "store", `minute ${look}`);
        yield* pass(minute);
      }
      assert.deepEqual(yield* pool.inventory, []);
      assert.equal(pool.states.at(-1), "limited");
      // Its worker tries once an hour, and the closed pool adds nothing.
      assert.ok(store.total() - before <= 14, `${store.total() - before}`);
      store.trouble(undefined);
      let cause = yield* pool.cause;
      for (let minutes = 0; cause !== "none"; minutes += 1) {
        assert.equal(cause, "store", `${minutes} minutes back`);
        assert.ok(minutes <= 66, "it never came back");
        yield* pass(minute);
        cause = yield* pool.cause;
      }
      assert.deepEqual(yield* pool.inventory, accounts);
    })
  );
});

// Its worker tries again once an hour. A slow 1Password is unreachable then.
test.each(["silent", "unreachable"])(
  "after 25 hours at the limit one %s status answer does not end the wait",
  async (answer) => {
    await exercise((pool, store) =>
      Effect.gen(function* missOne() {
        yield* outlastLimit(pool, store);
        assert.equal(yield* pool.cause, "store");
        if (answer === "silent") {
          store.loseStatus();
        } else {
          store.trouble("unreachable");
        }
        for (let look = 0; pool.states.at(-1) === "limited"; look += 1) {
          assert.ok(look < 14 * 60, "nobody looked");
          yield* pass(5000);
          assert.equal(yield* pool.cause, "store");
        }
        assert.equal(pool.states.at(-1), "unreachable");
        store.loseStatus(false);
        store.trouble("limited");
        for (let look = 0; look < 140; look += 1) {
          assert.equal(yield* pool.cause, "store");
          yield* pass(5000);
        }
        assert.equal(pool.states.at(-1), "limited");
      })
    );
  }
);

test("a store worker that falls silent at the limit ends the wait within minutes", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* fallSilent() {
      yield* outlastLimit(pool, store);
      assert.equal(yield* pool.cause, "store");
      store.loseStatus();
      let cause = "store";
      let seconds = 0;
      while (cause === "store" && seconds < 10 * 60) {
        yield* pass(5000);
        seconds += 5;
        cause = yield* pool.cause;
      }
      assert.equal(cause, "other");
      assert.ok(seconds <= 6 * 60, `${seconds} s`);
    })
  );
});

// Then its worker says ok from the vault alone, until the next item is refused.
test("a limit on items alone never ends the wait, whatever the vault says", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* refuseItems() {
      yield* pass(46 * minute);
      store.trouble("limited_reads");
      const words = new Set<string | undefined>();
      const causes = new Set<string>();
      for (let look = 0; look < 30 * 60; look += 1) {
        yield* pass(minute);
        const cause = yield* pool.cause;
        assert.notEqual(cause, "other", `minute ${look}`);
        if (look > 26 * 60) {
          causes.add(cause);
          words.add(pool.states.at(-1));
        }
      }
      assert.deepEqual([...causes], ["store"]);
      assert.ok(words.has("limited"), [...words].join(" "));
      store.trouble(undefined);
      yield* pass(10 * minute);
      yield* settle(pool);
      yield* pass(minute);
      assert.equal(yield* pool.cause, "none");
    })
  );
});

test("at the limit the pool waits as soon as its last account is in doubt, and no earlier", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* loseAll() {
      store.trouble("limited");
      yield* settle(pool);
      for (const [index, name] of accounts.entries()) {
        assert.equal(yield* pool.cause, "none", name);
        store.rotate(name, sealed(), index + 1);
      }
      assert.equal(yield* pool.cause, "store");
    })
  );
});

test("a store whose worker says nothing is never the cause, one missed answer aside", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* silence() {
      yield* pass(46 * minute);
      store.trouble("auth_failed");
      yield* settle(pool);
      assert.equal(yield* pool.cause, "store");
      store.loseStatus();
      yield* pass(5 * minute);
      yield* pool.ready;
      assert.equal(yield* pool.cause, "store");
      yield* pass(5 * minute);
      yield* pool.ready;
      assert.equal(yield* pool.cause, "other");
    })
  );
  await exercise((pool, store) =>
    Effect.gen(function* silentFromTheStart() {
      yield* pass(46 * minute);
      store.trouble("unreachable");
      store.loseStatus();
      yield* settle(pool);
      yield* pass(20 * minute);
      assert.equal(yield* pool.cause, "other");
    })
  );
});

test("what happens to one account during the wait does not end it", async () => {
  const changes = {
    "is signed out": (pool: Pool) => {
      pool.signOut(account);
    },
    "gets another record": (_pool: Pool, store: Store) => {
      store.rotate(account, sealed(), 1);
    },
  } as const;
  await Promise.all(
    Object.entries(changes).map(async ([name, change]) => {
      await exercise((pool, store) =>
        Effect.gen(function* wait() {
          yield* pass(46 * minute);
          store.trouble("auth_failed");
          yield* settle(pool);
          assert.equal(yield* pool.cause, "store", name);
          change(pool, store);
          for (let look = 0; look < 12; look += 1) {
            assert.equal(yield* pool.cause, "store", name);
            assert.equal(yield* pool.use(account), false, name);
            yield* pass(5 * minute);
          }
          store.trouble(undefined);
          yield* pass(5 * minute);
          yield* pool.ready;
          yield* pass(1000);
          assert.equal(yield* pool.ready, true, name);
        })
      );
    })
  );
});

test("a pool with a metered account waits like any other", async () => {
  await run(
    Effect.gen(function* serve() {
      const pair = [account, "metered"];
      const store = countingStore(pair);
      store.addKey("metered");
      const pool = yield* openWriter(pair, store, ["metered"]);
      assert.equal(yield* pool.ready, true);
      yield* pass(46 * minute);
      store.trouble("auth_failed");
      yield* settle(pool);
      for (let look = 0; look < 12; look += 1) {
        assert.equal(yield* pool.cause, "store");
        yield* pass(minute);
      }
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});

test("a fault of the pool's own beside the store's keeps its own path", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* loseReader() {
      yield* pass(46 * minute);
      store.trouble("auth_failed");
      yield* settle(pool);
      store.share(account, ["pools", "other"]);
      assert.equal(yield* pool.cause, "other");
    })
  );
});

test.each([
  ["permission_denied", "store"],
  ["vault_not_found", "store"],
  ["token_missing", "other"],
  ["vault_not_set", "other"],
] as const)("a store worker that says %s means the %s", async (word, cause) => {
  await exercise((pool, store) =>
    Effect.gen(function* say() {
      yield* pass(46 * minute);
      store.trouble(word);
      yield* settle(pool);
      assert.equal(yield* pool.cause, cause);
    })
  );
});

test("one item the store cannot find is not an outage of the store", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* missOne() {
      yield* pass(46 * minute);
      store.miss(account);
      yield* settle(pool);
      yield* pass(15 * minute);
      // Its account is out alone, so there is nothing to wait for.
      assert.equal(yield* pool.cause, "none");
      assert.equal(yield* pool.use(account), false);
    })
  );
});

/** Runs it while the clock goes on, and answers how long it took. */
const timed = <A>(work: Effect.Effect<A>) =>
  Effect.gen(function* measure() {
    const began = yield* Clock.currentTimeMillis;
    const fiber = yield* Effect.forkChild(work, { startImmediately: true });
    const ended = () => fiber.pollUnsafe() !== undefined;
    while (!ended()) {
      yield* Effect.yieldNow.pipe(Effect.repeat({ times: 2000, until: ended }));
      if (!ended()) {
        yield* pass(100);
      }
    }
    const ms = (yield* Clock.currentTimeMillis) - began;
    return { found: yield* Fiber.join(fiber), ms };
  });

test("a store that is slow to say how it is holds no readiness check up", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* serveSlowly() {
      store.slow(0, 10_500);
      const before = store.looks();
      for (let second = 5; second <= 60; second += 5) {
        yield* pass(5000);
        const { found, ms } = yield* timed(pool.ready);
        assert.equal(found, true);
        // The writer's status is cut after 1.5 seconds.
        assert.ok(ms < 1000, `${ms} ms at second ${second}`);
      }
      // It is still asked every 15 seconds.
      assert.equal(store.looks() - before, 4);
    })
  );
});

test.each([
  [10_500, "store"],
  [16_000, "other"],
] as const)(
  "a worker that takes %s ms to say that the store is away means the %s",
  async (ms, cause) => {
    await exercise((pool, store) =>
      Effect.gen(function* loseSlowly() {
        yield* pass(46 * minute);
        store.trouble("unreachable");
        store.slow(0, ms);
        for (let look = 0; look < 20; look += 1) {
          yield* timed(pool.ready);
          yield* pass(minute);
        }
        assert.equal((yield* timed(pool.cause)).found, cause);
      })
    );
  }
);

test("a store that comes back for a moment only does not end the wait, but not for ever", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* flicker() {
      yield* pass(46 * minute);
      store.trouble("unreachable");
      yield* settle(pool);
      yield* pass(15 * minute);
      assert.equal(yield* pool.cause, "store");
      // Its worker finds the vault, and remembers it for ten minutes.
      store.trouble(undefined);
      store.loseReads();
      const causes: string[] = [];
      for (let look = 0; look < 160; look += 1) {
        yield* pass(5000);
        const cause = yield* pool.cause;
        if (pool.states.at(-1) === "ok") {
          causes.push(cause);
        }
      }
      // Ten minutes of its ok, and none from the twelfth on.
      assert.ok(causes.slice(0, 120).every((cause) => cause === "store"));
      const late = causes.slice(144);
      assert.ok(late.length > 0 && late.every((cause) => cause === "other"));
      store.loseReads(false);
      yield* pass(15 * minute);
      yield* pool.ready;
      assert.equal(yield* pool.ready, true);
    })
  );
});

test("only the first check waits for a store worker that hangs, also with an account in doubt", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* hang() {
      store.rotate(account, sealed(), 1);
      store.miss(account);
      store.slow(0, 16_000);
      yield* pass(6 * minute);
      const times: number[] = [];
      for (let second = 0; second < 14; second += 2) {
        const { found, ms } = yield* timed(pool.ready);
        assert.equal(found, true);
        times.push(ms);
        yield* pass(2000 - ms);
      }
      assert.ok(
        times.slice(1).every((ms) => ms < 500),
        times.join(" ")
      );
    })
  );
});

test("a store that answers with nothing usable is back, and the fault is the pool's own", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* spoil() {
      yield* pass(46 * minute);
      store.trouble("unreachable");
      yield* settle(pool);
      yield* pass(15 * minute);
      assert.equal(yield* pool.cause, "store");
      for (const name of accounts) {
        store.editItem(name, "not a record");
      }
      store.trouble(undefined);
      yield* pass(5 * minute);
      yield* pool.ready;
      yield* pass(15_000);
      yield* pool.ready;
      assert.equal(yield* pool.cause, "other");
    })
  );
});

test("a pool with one account notices in time that its store can be read again", async () => {
  await run(
    Effect.gen(function* alone() {
      const store = countingStore([account]);
      const pool = yield* openWriter([account], store);
      assert.equal(yield* pool.ready, true);
      yield* pass(46 * minute);
      store.trouble("unreachable");
      yield* settle(pool);
      yield* pass(15 * minute);
      store.trouble(undefined);
      store.loseReads();
      let ok = 0;
      let cause = yield* pool.cause;
      // Its worker says ok from memory. Reads work again only after 8 minutes.
      while (cause !== "none" && ok < 11 * 60) {
        yield* pass(5000);
        cause = yield* pool.cause;
        if (pool.states.at(-1) === "ok") {
          ok += 5;
          assert.notEqual(cause, "other", `${ok} s`);
          store.loseReads(ok < 8 * 60);
        }
      }
      assert.equal(cause, "none");
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});
