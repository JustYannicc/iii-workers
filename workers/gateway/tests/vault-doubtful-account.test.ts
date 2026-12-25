// One account nobody can vouch for is out alone. The others go on for sixty
// minutes after their last read, however the store fails.
import "iii-effect/private";
import assert from "node:assert/strict";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";

import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { probeReads } from "../src/proxy/vault-probes.ts";
import {
  accountsNamed,
  countingStore,
  openWriter,
  pass,
  run,
  sealed,
} from "./vault-store-fixture.ts";

const minute = 60_000;
const everyone = accountsNamed(14);
const [doubtful = "", ...others] = everyone;

type Store = ReturnType<typeof countingStore>;
type Pool = Effect.Success<ReturnType<typeof openWriter>>;

const exercise = async (
  body: (pool: Pool, store: Store) => Effect.Effect<void>,
  accounts: readonly string[] = everyone
) => {
  await run(
    Effect.gen(function* serve() {
      const store = countingStore(accounts);
      const pool = yield* openWriter(accounts, store);
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      yield* pass(5 * minute);
      yield* body(pool, store);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
};

// The store takes the claim and its answer is lost, so nobody knows its end. A
// second write in that place goes on being looked for and is no doubt yet.
const renewUnclear = (pool: Pool, store: Store) =>
  Effect.gen(function* renew() {
    store.refuseLanded();
    const { status } = yield* pool.claim(doubtful);
    assert.equal(status, 403);
    assert.ok(pool.outcomes.includes("refresh:uncertain"));
  });

/** The most looks in a row that found the pool not ready. */
const longest = (seen: readonly boolean[]) =>
  Math.max(
    ...seen
      .map((ready) => (ready ? " " : "x"))
      .join("")
      .split(" ")
      .map((run_) => run_.length)
  );

const troubles = {
  unreachable: (store: Store) => {
    store.trouble("unreachable");
  },
  silent: (store: Store) => {
    store.trouble("unreachable");
    store.loseStatus();
  },
} as const;

test.each(["unreachable", "silent"] as const)(
  "a renewal ends unclear, then the store is %s: thirteen accounts serve for an hour",
  async (trouble) => {
    await exercise((pool, store) =>
      Effect.gen(function* lose() {
        yield* renewUnclear(pool, store);
        troubles[trouble](store);
        for (let minutes = 5; minutes < 60; minutes += 5) {
          assert.equal(yield* pool.ready, true, `after ${minutes} minutes`);
          assert.equal(yield* pool.use(doubtful), false);
          for (const account of others) {
            assert.equal(yield* pool.use(account), true, account);
          }
          yield* pass(5 * minute);
        }
        // Nobody can vouch for anything any more.
        assert.equal(yield* pool.ready, false);
      })
    );
  }
);

test.each([true, false])(
  "a new sign-in waits for a store that is gone, landed: %s: thirteen accounts serve meanwhile, then all",
  async (landed) => {
    await exercise((pool, store) =>
      Effect.gen(function* wait() {
        yield* pool.claim(doubtful);
        // The journal calls an account busy while its change is under way.
        pool.busy.add(doubtful);
        if (landed) {
          store.refuseLanded();
        } else {
          store.trouble("unreachable");
        }
        const { writes } = store.count;
        const looks = store.looks();
        const commit = yield* Effect.forkChild(pool.commit(doubtful, sealed()));
        // The write crosses a real socket. Only then does the store go away.
        yield* Effect.yieldNow.pipe(
          Effect.repeat({
            until: () => store.count.writes > writes || store.looks() > looks,
          })
        );
        store.trouble("unreachable");
        for (let minutes = 5; minutes < 60; minutes += 5) {
          assert.equal(yield* pool.ready, true, `after ${minutes} minutes`);
          assert.equal(yield* pool.use(doubtful), false);
          for (const account of others) {
            assert.equal(yield* pool.use(account), true, account);
          }
          yield* pass(5 * minute);
        }
        assert.equal(commit.pollUnsafe(), undefined);
        store.trouble(undefined);
        yield* pass(30 * minute);
        assert.equal((yield* Fiber.join(commit)).status, 200);
        pool.busy.delete(doubtful);
        assert.ok(!pool.outcomes.includes("refresh:uncertain"));
        assert.equal(yield* pool.ready, true);
        assert.equal(yield* pool.use(doubtful), true);
      })
    );
  }
);

const lose = (pool: Pool, store: Store) =>
  Effect.gen(function* loseStore() {
    store.trouble("unreachable");
    yield* pool.ready;
    yield* pass(15_000);
  });

test("a claim that ends unclear and a sign-out cost only their own account", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* claimAndLeave() {
      store.refuseLanded();
      yield* pool.claim(doubtful);
      assert.ok(pool.outcomes.includes("refresh:uncertain"));
      yield* lose(pool, store);
      const [leaving = "", staying = ""] = others;
      pool.signOut(leaving);
      assert.equal(yield* pool.ready, true);
      assert.equal(yield* pool.use(doubtful), false);
      assert.equal(yield* pool.use(leaving), false);
      assert.equal(yield* pool.use(staying), true);
    })
  );
});

test("an account in doubt stays out after the store is back, until somebody has repaired it", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* comeBack() {
      yield* renewUnclear(pool, store);
      yield* lose(pool, store);
      assert.equal(yield* pool.ready, true);
      store.trouble(undefined);
      yield* pass(20 * minute);
      yield* pool.ready;
      yield* pool.inventory;
      assert.equal(yield* pool.ready, true);
      assert.equal(yield* pool.use(doubtful), false);
      // Reconciled: the journal frees it, and its record is read again.
      pool.blocked.delete(doubtful);
      yield* pool.inventory;
      assert.equal(yield* pool.use(doubtful), true);
    })
  );
});

test("an account whose record changed during the outage serves only what was read again", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* change() {
      yield* lose(pool, store);
      store.rotate(doubtful, "x".repeat(64), 1);
      assert.equal(yield* pool.ready, true);
      assert.equal(yield* pool.use(doubtful), false);
      yield* pass(20 * minute);
      assert.equal(yield* pool.use(doubtful), false);
      store.trouble(undefined);
      yield* pass(20 * minute);
      yield* pool.ready;
      yield* pool.inventory;
      assert.equal(pool.held.get(doubtful), "x".repeat(64));
      assert.equal(yield* pool.use(doubtful), true);
    })
  );
});

test("a pool in which no other account can serve is not ready, as before", async () => {
  const last = {
    "is signed out": (pool: Pool) => {
      pool.signOut(others[0] ?? "");
    },
    "waits for a person": (pool: Pool) => {
      pool.blocked.add(others[0] ?? "");
    },
    "is being changed": (pool: Pool) => {
      pool.busy.add(others[0] ?? "");
    },
    "was never signed in": (_pool: Pool, store: Store) => {
      store.rotate(others[0] ?? "", "empty", 1);
    },
  } as const;
  const pair = [doubtful, others[0] ?? ""];
  await Promise.all(
    Object.entries(last).map(async ([name, end]) => {
      await run(
        Effect.gen(function* serve() {
          const store = countingStore(pair);
          const pool = yield* openWriter(pair, store);
          if (name === "was never signed in") {
            end(pool, store);
          }
          assert.equal(yield* pool.ready, true, name);
          yield* pool.inventory;
          yield* renewUnclear(pool, store);
          store.trouble("unreachable");
          yield* pool.ready;
          yield* pass(15_000);
          if (name !== "was never signed in") {
            assert.equal(yield* pool.ready, true, name);
            end(pool, store);
          }
          assert.equal(yield* pool.ready, false, name);
        }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
      );
    })
  );
});

test("a metered account never speaks for the pool", async () => {
  await run(
    Effect.gen(function* serve() {
      const pair = [doubtful, "metered"];
      const store = countingStore(pair);
      store.addKey("metered");
      const pool = yield* openWriter(pair, store, ["metered"]);
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      yield* renewUnclear(pool, store);
      store.miss(doubtful);
      assert.equal(yield* pool.ready, false);
      store.miss(undefined);
      yield* pass(minute);
      assert.equal(yield* pool.ready, true);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});

test("a record that no account can hold puts only its own out, at every look", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* spoil() {
      store.rotate(doubtful, "not a record", 1);
      for (let look = 0; look < 12; look += 1) {
        assert.equal(yield* pool.ready, true);
        assert.equal(yield* pool.use(doubtful), false);
        yield* pass(5000);
      }
    })
  );
});

const requestWith = (ticket: string) => {
  const req = new IncomingMessage(new Socket());
  req.headers["x-pool-probe"] = ticket;
  return req;
};

test("overlapping checks keep what they found to themselves", async () => {
  const both = Promise.withResolvers<undefined>();
  const found: ("doubted" | "serving")[] = ["doubted", "serving"];
  const probes = probeReads({
    accounts: everyone,
    expectedBackend: "counted",
    readiness: async (_signal, ticket) => {
      const mine = found.shift();
      assert.ok(mine);
      probes.note(requestWith(ticket), mine);
      if (found.length === 0) {
        both.resolve(undefined);
      }
      await both.promise;
      return true;
    },
  });
  const check = Effect.isSuccess(probes.verify);
  assert.deepEqual(await run(Effect.all([check, check], { concurrency: 2 })), [
    false,
    true,
  ]);
});

test.each([
  ["says nothing for two seconds, then fails", true, 2000],
  ["answers after 0.8 seconds each time", false, 800],
  ["answers after 1.5 seconds each time", false, 1500],
] as const)(
  "many checks at once pass although the store's worker %s",
  async (_name, gone, ms) => {
    await exercise(
      (pool, store) =>
        Effect.gen(function* crowd() {
          store.rotate(doubtful, sealed(), 1);
          // One record alone fails, so nobody knows yet that it is the store.
          store.miss(doubtful);
          store.loseStatus(gone);
          store.slow(0, ms);
          yield* pass(6 * minute);
          const before = store.looks();
          const checks = yield* Effect.all(
            Array.from({ length: 12 }, () => pool.ready),
            { concurrency: 12 }
          ).pipe(Effect.timeoutOption(5000), Effect.forkChild);
          yield* Effect.yieldNow.pipe(
            Effect.repeat({
              until: () =>
                checks.pollUnsafe() !== undefined || store.looks() > before,
            })
          );
          for (let second = 0; second < 5; second += 1) {
            yield* pass(1000);
            yield* Effect.yieldNow.pipe(
              Effect.repeat({
                times: 2000,
                until: () => checks.pollUnsafe() !== undefined,
              })
            );
          }
          assert.deepEqual(
            yield* Fiber.join(checks),
            Option.some(Array.from({ length: 12 }, () => true))
          );
          // Few enough accounts for one socket's queue of connections.
        }),
      everyone.slice(0, 4)
    );
  }
);

test("a store that refuses the pool closes it for every account", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* refuse() {
      store.trouble("auth_failed");
      yield* pass(41 * minute);
      yield* pool.ready;
      yield* pass(15_000);
      assert.equal(yield* pool.ready, false);
    })
  );
});

test("a new writer still has to read every record before it is ready", async () => {
  await run(
    Effect.gen(function* start() {
      const store = countingStore(everyone);
      store.miss(doubtful);
      const pool = yield* openWriter(everyone, store);
      assert.equal(yield* pool.ready, false);
      store.miss(undefined);
      yield* pass(minute);
      assert.equal(yield* pool.ready, true);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});

test("a store that hangs closes the pool for single looks only, ever more rarely", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* hang() {
      yield* renewUnclear(pool, store);
      store.loseStatus();
      store.slow(8000);
      const seen: boolean[] = [];
      // Twelve minutes. Each look is cut after five seconds, as in the writer.
      for (let look = 0; look < 144; look += 1) {
        const before = store.count.reads;
        const check = yield* pool.ready.pipe(
          Effect.timeoutOption(5000),
          Effect.forkChild
        );
        // The question crosses a real socket. Only then may time pass.
        yield* Effect.yieldNow.pipe(
          Effect.repeat({
            until: () =>
              check.pollUnsafe() !== undefined || store.count.reads > before,
          })
        );
        yield* pass(5000);
        seen.push(Option.getOrElse(yield* Fiber.join(check), () => false));
      }
      const closed = seen.flatMap((ready, look) => (ready ? [] : [look]));
      assert.equal(longest(seen), 1);
      assert.ok(closed.length <= 8, `closed for looks ${closed.join(", ")}`);
      assert.equal(yield* pool.use(doubtful), false);
    })
  );
});
