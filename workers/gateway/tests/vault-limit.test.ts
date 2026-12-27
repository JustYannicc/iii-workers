// What the pool does when its store refuses requests, for its limit or for
// any other reason: idle, serving, renewing, signing in and being replaced.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import type { Scope } from "effect";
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
const hour = 60 * minute;
const accounts = accountsNamed(3);

const drill = async <A, E>(
  body: (given: {
    store: ReturnType<typeof countingStore>;
    pool: Effect.Success<ReturnType<typeof openWriter>>;
  }) => Effect.Effect<A, E, Scope.Scope>
) =>
  await run(
    Effect.gen(function* prepared() {
      const store = countingStore(accounts);
      const pool = yield* openWriter(accounts, store);
      assert.equal(yield* pool.ready, true);
      assert.deepEqual(yield* pool.inventory, accounts);
      return yield* body({ store, pool });
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );

test("idle at the limit: confirmed accounts stay for 25 hours, and the store is left alone", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* idle() {
      store.trouble("limited");
      const before = store.total();
      for (let half = 0; half < 48; half += 1) {
        yield* pass(30 * minute);
        assert.equal(yield* pool.ready, true);
        assert.deepEqual(yield* pool.inventory, accounts);
      }
      assert.equal(pool.states.at(-1), "limited");
      // The store's worker tries again once an hour, and nobody else does.
      assert.ok(store.total() - before <= 40, `${store.total() - before}`);
      yield* pass(70 * minute);
      assert.deepEqual(yield* pool.inventory, []);
      assert.equal(yield* pool.cause, "store");
      store.trouble(undefined);
      yield* pass(hour);
      yield* pool.ready;
      assert.equal(pool.states.at(-1), "ok");
      assert.equal(yield* pool.ready, true);
      assert.deepEqual(yield* pool.inventory, accounts);
    })
  );
});

test("serving at the limit: answers go on and a due renewal keeps the old credential", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* serving() {
      store.trouble("limited");
      const record = pool.held.get("account-1");
      // Nobody knows of the limit yet. The claim finds it.
      const found = yield* pool.claim("account-1");
      assert.equal(found.status, 409);
      assert.equal(found.body, '{"status":"not_rotated","reason":"not_sent"}');
      assert.deepEqual(pool.outcomes, ["refresh:denied"]);
      // From here on none is started, so none is recorded.
      const spent = store.total();
      yield* pass(5 * minute);
      assert.equal((yield* pool.claim("account-1")).status, 409);
      assert.equal((yield* pool.claim("account-2")).status, 409);
      assert.deepEqual(pool.outcomes, ["refresh:denied"]);
      // One look by the store's worker, whose own wait was over.
      assert.ok(store.total() - spent <= 1);
      assert.equal(pool.blocked.size, 0);
      yield* pass(2 * hour);
      assert.equal(yield* pool.request("account-1"), true);
      assert.equal(yield* pool.use("account-1"), true);
      assert.equal(store.valueNow("account-1"), record);
      store.trouble(undefined);
      yield* pass(hour);
      yield* pool.ready;
      assert.equal(yield* pool.ready, true);
      assert.equal((yield* pool.renew("account-1")).status, 200);
    })
  );
});

test("a sign-in at the limit writes nothing and blocks nothing", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* signingIn() {
      const record = store.valueNow("account-1");
      store.trouble("limited");
      assert.equal((yield* pool.signIn("account-1")).status, 403);
      assert.deepEqual(pool.outcomes, []);
      assert.equal(store.valueNow("account-1"), record);
      assert.equal(pool.blocked.size, 0);
      assert.equal(yield* pool.ready, true);
      store.trouble(undefined);
      yield* pass(minute);
      assert.equal(yield* pool.ready, true);
      assert.equal((yield* pool.signIn("account-1")).status, 200);
    })
  );
});

test("a replacement at the limit is not ready, asks little, and starts once the store answers", async () => {
  await drill(({ store }) =>
    Effect.gen(function* replaced() {
      store.trouble("limited");
      const next = yield* openWriter(accounts, store);
      const before = store.total();
      for (let poll = 0; poll < 120; poll += 1) {
        assert.equal(yield* next.ready, false);
        yield* pass(5000);
      }
      assert.deepEqual(yield* next.inventory, []);
      assert.ok(store.total() - before <= 6, `${store.total() - before}`);
      assert.equal(next.states.at(-1), "limited");
      // It has proven no record yet, so it is no pool that waits.
      assert.equal(yield* next.cause, "other");
      store.trouble(undefined);
      yield* pass(20 * minute);
      yield* next.ready;
      assert.equal(yield* next.ready, true);
      assert.deepEqual(yield* next.inventory, accounts);
    })
  );
});

test("at the limit a record changed elsewhere takes out its account alone", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* changed() {
      store.trouble("limited");
      yield* pass(hour);
      assert.equal(yield* pool.ready, true);
      store.rotate("account-2", "x".repeat(64), 1);
      assert.equal(yield* pool.ready, true);
      assert.deepEqual(yield* pool.inventory, ["account-1", "account-3"]);
      assert.equal(yield* pool.use("account-2"), false);
      // One whose reader was taken away stops the pool, as ever.
      store.share("account-1", []);
      assert.equal(yield* pool.use("account-1"), false);
      assert.equal(yield* pool.ready, false);
    })
  );
});

test.each(["unreachable", "status lost at a limit"])(
  "without the store's own word marks hold for one hour only: %s",
  async (reason) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* silent() {
        if (reason === "unreachable") {
          store.trouble("unreachable");
        } else {
          store.trouble("limited");
          yield* pass(46 * minute);
          assert.equal(yield* pool.ready, true);
          assert.equal(pool.states.at(-1), "limited");
          store.loseStatus();
          yield* pass(minute);
          assert.equal(yield* pool.ready, true);
          assert.equal(pool.states.at(-1), "unreachable");
        }
        yield* pass(reason === "unreachable" ? 59 * minute : 12 * minute);
        assert.equal(yield* pool.ready, true);
        assert.deepEqual(yield* pool.inventory, accounts);
        yield* pass(2 * minute);
        assert.equal(yield* pool.ready, false);
        assert.deepEqual(yield* pool.inventory, []);
      })
    );
  }
);

test("an account the store missed keeps its hour although the others were read", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* missed() {
      store.miss("account-1");
      yield* pass(45 * minute);
      assert.equal(yield* pool.ready, true);
      assert.deepEqual(yield* pool.inventory, accounts);
      assert.equal(pool.states.at(-1), "ok");
      yield* pass(14 * minute);
      assert.deepEqual(yield* pool.inventory, accounts);
      yield* pass(2 * minute);
      assert.deepEqual(yield* pool.inventory, ["account-2", "account-3"]);
    })
  );
});

test("a store token that was taken away stops the pool within the store's lookup time", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* revoked() {
      store.trouble("auth_failed");
      yield* pass(9 * minute);
      assert.equal(yield* pool.ready, true);
      yield* pass(minute + 15_000);
      assert.equal(yield* pool.ready, false);
      assert.deepEqual(yield* pool.inventory, []);
      assert.equal(pool.states.at(-1), "refused");
    })
  );
});

test("a record deleted in the store itself puts its account out within the hour and is then asked for rarely", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* deleted() {
      store.editItem("account-1", undefined);
      yield* pass(59 * minute);
      assert.equal(yield* pool.ready, true);
      yield* pass(2 * minute);
      assert.equal(yield* pool.ready, true);
      assert.equal(yield* pool.use("account-1"), false);
      assert.deepEqual(yield* pool.inventory, ["account-2", "account-3"]);
      const before = store.count.reads;
      for (let poll = 0; poll < 360; poll += 1) {
        yield* pass(5000);
        assert.equal(yield* pool.ready, true);
      }
      const asked = store.count.reads - before;
      // Doubling from five seconds to fifteen minutes.
      assert.ok(asked <= 12, `${asked} reads in half an hour`);
    })
  );
});

// The store can't send a record again at its limit, so a moment in which the
// writer could not answer must not cost the proxy the one it holds.
test("at the limit a change under way does not lose its account", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* moment() {
      store.trouble("limited");
      yield* pass(hour);
      assert.equal(yield* pool.ready, true);
      pool.busy.add("account-1");
      assert.deepEqual(yield* pool.inventory, ["account-2", "account-3"]);
      pool.busy.clear();
      assert.deepEqual(yield* pool.inventory, accounts);
      // One that was signed out, or that nobody can vouch for, is refused.
      pool.blocked.add("account-1");
      assert.deepEqual(yield* pool.inventory, ["account-2", "account-3"]);
      assert.equal(pool.held.has("account-1"), false);
    })
  );
});

// Between a renewal's two writes only the commit still holds a sign-in, the
// new one or the old one on its way back.
test.each(["limited", "no_writes", "auth_failed"] as const)(
  "a commit the store refuses (%s) waits and lands once the store takes it",
  async (trouble) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* patient() {
        assert.equal((yield* pool.claim("account-1")).status, 200);
        const value = sealed();
        store.trouble(trouble);
        const commit = yield* Effect.forkScoped(
          pool.commit("account-1", value)
        );
        const spent = store.total();
        for (let step = 0; step < 30; step += 1) {
          yield* pool.ready;
          yield* pass(minute);
        }
        assert.deepEqual(pool.outcomes, ["refresh:applied"]);
        assert.notEqual(store.valueNow("account-1"), value);
        assert.ok(store.total() - spent < 60, `${store.total() - spent}`);
        store.trouble(undefined);
        for (let step = 0; step < 34 && pool.outcomes.length < 2; step += 1) {
          yield* pool.ready;
          yield* pass(minute);
        }
        assert.equal((yield* Fiber.join(commit)).status, 200);
        assert.deepEqual(pool.outcomes, ["refresh:applied", "refresh:applied"]);
        assert.equal(store.valueNow("account-1"), value);
      })
    );
  }
);

// The store's own worker pauses after each refusal, ever longer, and refuses
// by itself meanwhile. The tries have to outlast that too.
test.each(
  (["limited", "no_writes"] as const).flatMap((trouble) =>
    [30, 44, 50, 60].map((minutes) => ({ minutes, trouble }))
  )
)(
  "a commit lands after a limit ($trouble) of $minutes minutes",
  async ({ minutes, trouble }) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* outlast() {
        assert.equal((yield* pool.claim("account-1")).status, 200);
        const value = sealed();
        store.trouble(trouble);
        const commit = yield* Effect.forkScoped(
          pool.commit("account-1", value)
        );
        for (let step = 0; step < 100 && pool.outcomes.length < 2; step += 1) {
          if (step === minutes) {
            store.trouble(undefined);
          }
          yield* pool.ready;
          yield* pass(minute);
        }
        assert.equal((yield* Fiber.join(commit)).status, 200);
        assert.equal(store.valueNow("account-1"), value);
      })
    );
  }
);

// A renewal is lost once the proxy does not come back for its second write,
// and never while that write still waits for the store.
test("a renewal nobody finishes is called lost after three and a half minutes", async () => {
  await drill(({ pool }) =>
    Effect.gen(function* forsaken() {
      assert.equal((yield* pool.claim("account-1")).status, 200);
      yield* pass(209_000);
      assert.deepEqual(pool.forsaken, []);
      yield* pass(2000);
      assert.deepEqual(pool.forsaken, ["account-1"]);
      assert.equal((yield* pool.commit("account-1", sealed())).status, 403);
    })
  );
});

test.each([
  // The store's own pause outlasts the last try after a limit this long.
  { trouble: "limited", ends: 403 },
  { trouble: "no_answer", ends: 200 },
] as const)(
  "a renewal whose write waits for the store ($trouble) is not called lost",
  async ({ trouble, ends }) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* waiting() {
        assert.equal((yield* pool.claim("account-1")).status, 200);
        store.trouble(trouble);
        const commit = yield* Effect.forkScoped(
          pool.commit("account-1", sealed())
        );
        for (let step = 0; step < 88; step += 1) {
          yield* pool.ready;
          yield* pass(minute);
        }
        assert.deepEqual(pool.forsaken, []);
        assert.deepEqual(pool.outcomes, ["refresh:applied"]);
        store.trouble(undefined);
        for (let step = 0; step < 4; step += 1) {
          yield* pool.ready;
          yield* pass(minute);
        }
        // Now the journal has its outcome, so nothing is left to call lost.
        assert.equal((yield* Fiber.join(commit)).status, ends);
        assert.deepEqual(pool.outcomes, [
          "refresh:applied",
          ends === 200 ? "refresh:applied" : "refresh:denied",
        ]);
      })
    );
  }
);

// The write's own time limit says nothing about whether it lands. A hanging
// 1Password was seen to take up to five minutes.
test.each([
  { lands: 4 * minute, within: 5 },
  { lands: Number.POSITIVE_INFINITY, within: 6 },
])(
  "a commit out of time that lands after $lands ms keeps its sign-in",
  async ({ lands, within }) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* late() {
        assert.equal((yield* pool.claim("account-1")).status, 200);
        const value = sealed();
        store.delaySwap(lands);
        const commit = yield* Effect.forkScoped(
          pool.commit("account-1", value)
        );
        yield* pass(3 * minute);
        assert.deepEqual(pool.outcomes, ["refresh:applied"]);
        yield* pass((within - 3) * minute);
        assert.equal((yield* Fiber.join(commit)).status, 200);
        assert.equal(store.valueNow("account-1"), value);
        assert.deepEqual(pool.outcomes, ["refresh:applied", "refresh:applied"]);
      })
    );
  }
);

test.each([
  { failures: 3, lost: false },
  { failures: 1000, lost: true },
])(
  "a commit that $failures failed looks keep from the journal is not lost in silence",
  async ({ failures, lost }) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* refused() {
        assert.equal((yield* pool.claim("account-1")).status, 200);
        store.failLooks(failures);
        const commit = yield* Effect.forkScoped(
          pool.commit("account-1", sealed())
        );
        yield* pass(minute);
        assert.equal((yield* Fiber.join(commit)).status, lost ? 403 : 200);
        assert.deepEqual(pool.forsaken, lost ? ["account-1"] : []);
      })
    );
  }
);

// It lands late, and the store refuses every read right after. Each look costs
// the store a request, so the change alone must not set the pace.
test("a commit that landed unseen is looked for rarely and found in the end", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* unseen() {
      assert.equal((yield* pool.claim("account-1")).status, 200);
      const value = sealed();
      store.delaySwap(minute);
      const commit = yield* Effect.forkScoped(pool.commit("account-1", value));
      yield* pass(1000);
      store.trouble("unreachable");
      const spent = store.total();
      for (let step = 0; step < 60; step += 1) {
        yield* pass(minute);
      }
      assert.ok(store.total() - spent < 40, `${store.total() - spent}`);
      store.trouble(undefined);
      yield* pass(20 * minute);
      assert.equal((yield* Fiber.join(commit)).status, 200);
      assert.equal(store.valueNow("account-1"), value);
    })
  );
});

test("a planned stop while nobody knows whether a commit landed leaves it uncertain", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* stopping() {
      assert.equal((yield* pool.claim("account-1")).status, 200);
      store.delaySwap(Number.POSITIVE_INFINITY);
      const commit = yield* Effect.forkScoped(
        pool.commit("account-1", sealed())
      );
      yield* pass(minute);
      store.trouble("no_answer");
      pool.stop();
      yield* pass(2000);
      assert.equal((yield* Fiber.join(commit)).status, 403);
      assert.deepEqual(pool.outcomes, ["refresh:applied", "refresh:uncertain"]);
    })
  );
});

test("a commit out of time never replaces what a sign-out wrote meanwhile", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* signedOut() {
      assert.equal((yield* pool.claim("account-1")).status, 200);
      store.delaySwap(4 * minute);
      const commit = yield* Effect.forkScoped(
        pool.commit("account-1", sealed())
      );
      yield* pass(minute);
      const marker = `pool-v1.empty.${"c".repeat(64)}`;
      store.rotate("account-1", marker, 1);
      yield* pass(5 * minute);
      assert.equal((yield* Fiber.join(commit)).status, 403);
      assert.equal(store.valueNow("account-1"), marker);
      assert.deepEqual(pool.outcomes, ["refresh:applied", "refresh:uncertain"]);
    })
  );
});

// Each write a hanging store finishes late leaves an item nobody uses.
test.each([
  { hangs: 4, tries: 2, lands: true },
  // After 5, 15, 35 and 75 minutes, and once more at the end.
  { hangs: 60, tries: 5, lands: true },
  { hangs: 80, tries: 6, lands: true },
  { hangs: 95, tries: 6, lands: false },
])(
  "a commit is sent rarely to a store that hangs for $hangs minutes",
  async ({ hangs, tries, lands }) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* hanging() {
        assert.equal((yield* pool.claim("account-1")).status, 200);
        const value = sealed();
        const { writes } = store.count;
        store.trouble("no_answer");
        const commit = yield* Effect.forkScoped(
          pool.commit("account-1", value)
        );
        for (let step = 0; step < 110 && pool.outcomes.length < 2; step += 1) {
          yield* pool.ready;
          if (step === hangs) {
            store.trouble(undefined);
          }
          yield* pass(minute);
        }
        assert.equal((yield* Fiber.join(commit)).status, lands ? 200 : 403);
        // One that lands is two writes: the new item, and the old one's end.
        assert.equal(store.count.writes - writes, tries + (lands ? 1 : 0));
        assert.equal(store.valueNow("account-1") === value, lands);
      })
    );
  }
);

test("a commit that landed although the store refused it is found, not sent again", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* landed() {
      assert.equal((yield* pool.claim("account-1")).status, 200);
      store.refuseLanded();
      const { writes } = store.count;
      const value = sealed();
      const commit = yield* Effect.forkScoped(pool.commit("account-1", value));
      yield* pass(minute);
      assert.equal((yield* Fiber.join(commit)).status, 200);
      assert.equal(store.valueNow("account-1"), value);
      assert.equal(store.count.writes, writes + 2);
      assert.deepEqual(pool.outcomes, ["refresh:applied", "refresh:applied"]);
    })
  );
});

test("a write that landed is never taken for one that was refused", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* landed() {
      const record = store.valueNow("account-1");
      store.refuseLanded();
      assert.equal((yield* pool.claim("account-1")).status, 403);
      assert.notEqual(store.valueNow("account-1"), record);
      assert.deepEqual(pool.outcomes, ["refresh:uncertain"]);
      assert.ok(pool.blocked.has("account-1"));
    })
  );
});

test("at the limit a live answer hears that its record was replaced, and not of a value stored again", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* live() {
      const record = store.valueNow("account-1") ?? "";
      const known = pool.mark(record);
      store.trouble("limited");
      yield* pass(hour);
      yield* pool.ready;
      store.rotate("account-1", record, 1);
      assert.equal((yield* pool.ask("account-1", known)).status, 403);
      store.rotate("account-1", "x".repeat(64), 2);
      assert.deepEqual(yield* pool.ask("account-1", known), {
        status: 410,
        body: "",
      });
      // Only the holder of that very record is told.
      assert.equal(
        (yield* pool.ask("account-1", pool.mark("another"))).status,
        403
      );
    })
  );
});

// Seconds without the store's own word shorten the bound, as they should.
// They must not cost the proxies the records only the store could send again.
test.each(["silent", "unreachable"])(
  "at the limit one %s status answer pauses the accounts and loses none",
  async (answer) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* missed() {
        store.trouble("limited");
        for (let step = 0; step < 24; step += 1) {
          yield* pass(5 * minute);
          assert.equal(yield* pool.ready, true);
          assert.deepEqual(yield* pool.inventory, accounts);
        }
        if (answer === "silent") {
          store.loseStatus();
        } else {
          store.trouble("unreachable");
          yield* pass(hour);
        }
        yield* pass(5 * minute);
        assert.equal(yield* pool.ready, false);
        assert.deepEqual(yield* pool.inventory, []);
        assert.equal(pool.states.at(-1), "unreachable");
        store.loseStatus(false);
        store.trouble("limited");
        yield* pass(5 * minute);
        yield* pool.ready;
        assert.equal(pool.states.at(-1), "limited");
        assert.equal(yield* pool.ready, true);
        assert.deepEqual(yield* pool.inventory, accounts);
      })
    );
  }
);

test("while the store takes no writes, a busy account is not reported as one to cut", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* busyAccount() {
      const busyReply = '{"status":"not_rotated","reason":"drain_timeout"}';
      const unsent = '{"status":"not_rotated","reason":"not_sent"}';
      pool.streaming.add("account-1");
      assert.equal((yield* pool.claim("account-1")).body, busyReply);
      store.trouble("no_writes");
      assert.equal((yield* pool.claim("account-2")).body, unsent);
      assert.equal(pool.states.at(-1), "read_only");
      assert.equal((yield* pool.claim("account-1")).body, unsent);
      store.trouble(undefined);
      yield* pass(hour);
      assert.equal((yield* pool.renew("account-2")).status, 200);
      assert.equal((yield* pool.claim("account-1")).body, busyReply);
    })
  );
});

test.each(["silent", "unreachable", "limited"] as const)(
  "after a revoked store token a status that is %s opens no account",
  async (next) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* revoked() {
        store.trouble("auth_failed");
        yield* pass(11 * minute);
        assert.equal(yield* pool.ready, false);
        if (next === "silent") {
          store.loseStatus();
        } else {
          store.trouble(next);
        }
        for (let step = 0; step < 20; step += 1) {
          yield* pass(minute);
          assert.equal(yield* pool.ready, false);
          assert.deepEqual(yield* pool.inventory, []);
        }
        assert.equal(pool.states.at(-1), "refused");
        store.loseStatus(false);
        store.trouble(undefined);
        yield* pass(hour);
        yield* pool.ready;
        yield* pool.inventory;
        assert.equal(yield* pool.ready, true);
        assert.deepEqual(yield* pool.inventory, accounts);
      })
    );
  }
);

test("one refused write does not hide a busy account for longer than a quarter of an hour", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* refusedOnce() {
      pool.streaming.add("account-1");
      store.trouble("no_writes");
      yield* pool.claim("account-2");
      store.trouble(undefined);
      yield* pass(14 * minute);
      assert.match((yield* pool.claim("account-1")).body, /not_sent/u);
      yield* pass(2 * minute);
      assert.match((yield* pool.claim("account-1")).body, /drain_timeout/u);
    })
  );
});

test("the first account past its 25 hours is out alone", async () => {
  await drill(({ store, pool }) =>
    Effect.gen(function* oldest() {
      yield* pass(20 * minute);
      assert.equal((yield* pool.renew("account-3")).status, 200);
      store.trouble("limited");
      for (let step = 0; step < 298; step += 1) {
        yield* pass(5 * minute);
        yield* pool.ready;
      }
      assert.equal(yield* pool.ready, true);
      assert.deepEqual(yield* pool.inventory, ["account-3"]);
    })
  );
});

test.each(["silent", "unreachable"])(
  "a busy account is not reported as one to cut while the store is %s",
  async (outage) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* down() {
        pool.streaming.add("account-1");
        store.trouble("unreachable");
        if (outage === "silent") {
          store.loseStatus();
        }
        for (let step = 0; step < 50; step += 1) {
          yield* pass(minute);
          yield* pool.ready;
          yield* pool.inventory;
        }
        assert.match((yield* pool.claim("account-1")).body, /not_sent/u);
        store.loseStatus(false);
        store.trouble(undefined);
        yield* pass(5 * minute);
        yield* pool.ready;
        assert.match((yield* pool.claim("account-1")).body, /drain_timeout/u);
      })
    );
  }
);

// A store without a status function says nothing, well or not. One old failure
// is no outage, and a busy account's renewal has to come through.
test.each(["one refused claim", "another account's deleted record"])(
  "without a status, %s does not hold back a busy account's renewal",
  async (left) => {
    await drill(({ store, pool }) =>
      Effect.gen(function* healthy() {
        store.loseStatus();
        if (left === "one refused claim") {
          store.trouble("no_writes");
          yield* pool.claim("account-1");
          store.trouble(undefined);
        } else {
          store.editItem("account-2", undefined);
        }
        pool.streaming.add("account-1");
        const busy: number[] = [];
        for (let step = 1; step <= 36; step += 1) {
          yield* pass(5 * minute);
          yield* pool.ready;
          yield* pool.inventory;
          const { body } = yield* pool.claim("account-1");
          if (body.includes("drain_timeout")) {
            busy.push(step);
          }
        }
        // From the first quarter of an hour on, each time.
        assert.ok(busy.length >= 33, `${busy.length} of 36`);
      })
    );
  }
);
