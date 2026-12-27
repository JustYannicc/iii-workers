// A store whose worker does not understand the refusal it got. One such answer must not
// close a pool that is well, and a pool whose access was taken away must not go on
// for an hour because nobody knows the words.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Clock, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { test } from "vitest";

import { recordMarks } from "../src/proxy/vault-marks.ts";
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
  body: (pool: Pool, store: Store) => Effect.Effect<void>,
  names: readonly string[] = accounts
) => {
  await run(
    Effect.gen(function* serve() {
      const store = countingStore(names);
      const pool = yield* openWriter(names, store);
      assert.equal(yield* pool.ready, true);
      // Without one, `use` knows no record and says no to every account.
      assert.deepEqual(yield* pool.inventory, names);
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
      assert.equal(yield* watched(pool, 9 * minute), undefined);
      assert.equal(yield* pool.use("account-1"), true);
      const more = yield* watched(pool, 60 * minute);
      assert.ok(more !== undefined, "it never closed");
      const closed = 9 * minute + more;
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
      // One read in ten minutes, beside the ordinary round of three accounts. On
      // this clock two, since the first begins in the same instant as the status.
      const reads = store.count.reads - before;
      assert.ok(reads <= 2 * 18 + 4 * 3, `${reads} reads`);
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

test("after a long limit one odd answer pauses the accounts until the next look", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* afterLimit() {
      store.trouble("limited");
      assert.equal(yield* watched(pool, 3 * 60 * minute), undefined);
      store.trouble("not_understood");
      // Its worker first waits for the limit's own pause to end.
      const paused = yield* watched(pool, 70 * minute);
      assert.ok(paused !== undefined, "the last reads are three hours old");
      store.trouble(undefined);
      yield* pass(step);
      yield* pool.ready;
      yield* pass(second);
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
      // The one that waited longest is tried next.
      store.editItem("account-3", "pool-v2.other");
      store.trouble(undefined);
      let other = 0;
      for (let look = 0; look < 65; look += 1) {
        other = (yield* pool.cause) === "other" ? other + 1 : 0;
        // The supervisor stops a pool after 20 seconds without a cause outside.
        assert.ok(other < 4, `no cause outside for ${other} looks`);
        yield* pass(5 * second);
      }
      assert.equal(yield* pool.use("account-3"), false);
      assert.equal(yield* pool.use("account-1"), true);
      assert.equal(yield* pool.use("account-2"), true);
    })
  );
});

test.each([
  { all: 3, broken: 1 },
  { all: 3, broken: 2 },
  { all: 14, broken: 2 },
])(
  "$broken of $all records with a trouble of their own do not speak for the others",
  async ({ all, broken }) => {
    const names = accountsNamed(all);
    await exercise(
      (pool, store) =>
        Effect.gen(function* someDeleted() {
          for (const name of names.slice(0, broken)) {
            store.editItem(name, undefined);
          }
          store.oddStatus();
          assert.equal(yield* watched(pool, 90 * minute), undefined);
          assert.equal(yield* pool.use(names.at(-1) ?? ""), true);
        }),
      names
    );
  }
);

test("an account that nobody asks for any more does not hold up the trial of others", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* signedOut() {
      store.oddStatus();
      store.trouble("not_understood");
      assert.ok((yield* watched(pool, 20 * minute)) !== undefined);
      pool.blocked.add("account-3");
      store.editItem("account-1", undefined);
      store.trouble(undefined);
      let looks = 0;
      while (!(yield* pool.use("account-2")) && looks < 100) {
        yield* pool.use("account-1");
        yield* pass(step);
        looks += 1;
      }
      assert.ok(looks * step <= 16 * minute, `${looks} looks`);
    })
  );
});

test("a limit starts the ten minutes again while the pool is open", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* limitBetween() {
      store.trouble("not_understood");
      assert.equal(yield* watched(pool, 5 * minute), undefined);
      store.trouble("limited");
      assert.equal(yield* watched(pool, 10 * minute), undefined);
      assert.equal(pool.states.at(-1), "limited");
      store.trouble("not_understood");
      // Its worker first waits for the limit's own pause to end.
      const heard = pool.states.length;
      while (!pool.states.slice(heard).includes("not_understood")) {
        assert.equal(yield* watched(pool, step), undefined);
      }
      assert.equal(yield* watched(pool, 9 * minute), undefined);
      const closed = yield* watched(pool, 60 * minute);
      assert.ok(closed !== undefined && closed <= 6 * minute + 2 * step);
    })
  );
});

// What closed the pool, one after the other, before the limit began.
test.each([
  { said: ["auth_failed"], state: "refused" },
  { said: ["not_understood", "auth_failed"], state: "refused" },
  { said: ["not_understood"], state: "not_understood_limited" },
] as const)(
  "no limit opens a pool that $said closed",
  async ({ said, state }) => {
    await exercise((pool, store) =>
      Effect.gen(function* closedBefore() {
        for (const [nth, trouble] of said.entries()) {
          store.trouble(trouble);
          const last = nth === said.length - 1;
          const closed = yield* watched(pool, last ? 20 * minute : 2 * minute);
          assert.equal(closed !== undefined, last);
        }
        const before = store.count.reads;
        store.trouble("limited");
        for (let look = 0; look < 4 * 120; look += 1) {
          assert.equal(yield* pool.ready, false);
          yield* pass(2 * step);
        }
        assert.equal(yield* pool.use("account-1"), false);
        assert.equal(pool.states.at(-1), state);
        assert.equal(yield* pool.cause, "store");
        assert.ok(store.count.reads - before <= 2);
        store.trouble(undefined);
        // The limit's last pause can still have an hour to go.
        for (let look = 0; look < 70; look += 1) {
          yield* pool.ready;
          yield* pass(minute);
        }
        assert.equal(yield* pool.ready, true);
      })
    );
  }
);

test("a store that fails again after one unusable answer stays the cause", async () => {
  await exercise((pool, store) =>
    Effect.gen(function* failsAgain() {
      store.oddStatus();
      store.trouble("not_understood");
      assert.ok((yield* watched(pool, 20 * minute)) !== undefined);
      // No last read counts any more.
      for (let look = 0; look < 14; look += 1) {
        yield* pool.ready;
        yield* pass(5 * minute);
      }
      for (const name of accounts) {
        store.editItem(name, "pool-v2.other");
      }
      const before = store.count.reads;
      store.trouble(undefined);
      let other = 0;
      let answered = false;
      for (let look = 0; look < 240; look += 1) {
        other = (yield* pool.cause) === "other" ? other + 1 : 0;
        assert.ok(other < 4, `no cause outside for ${other} looks`);
        if (!answered && store.count.reads > before) {
          answered = true;
          store.trouble("not_understood");
        }
        yield* pass(5 * second);
      }
      assert.ok(answered);
    })
  );
});

test("a second read that works does not take the store away as the cause", async () => {
  const store = countingStore(accounts);
  await run(
    Effect.gen(function* twice() {
      const marks = recordMarks("a".repeat(64), "counted", accounts.length);
      const works = Effect.gen(function* answer() {
        yield* pass(second);
        marks.answered(yield* Clock.monotonicTimeNanos);
      });
      store.oddStatus();
      yield* marks.refresh;
      yield* pass(second);
      assert.equal(yield* marks.away, true);
      yield* works;
      yield* works;
      assert.equal(yield* marks.away, true);
      // Reads fail from here on, and its worker takes ten seconds to answer.
      store.slow(0, 10 * second);
      yield* pass(step);
      yield* marks.refresh;
      yield* pass(5 * second);
      assert.equal(yield* marks.away, true);
      yield* pass(6 * second);
      assert.equal(yield* marks.away, true);
      // Not for ever, once its worker plainly says ok.
      store.oddStatus(false);
      store.slow(0);
      yield* pass(step);
      yield* marks.refresh;
      yield* pass(12 * minute);
      assert.equal(yield* marks.away, false);
    }).pipe(
      Effect.provide(
        Layer.merge(
          testLayer({
            name: "pools",
            intercept: (asked) => store.answer(asked),
          }),
          TestClock.layer()
        )
      )
    )
  );
});
