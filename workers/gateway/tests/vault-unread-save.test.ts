// The store confirms that it saved a renewed sign-in, and the read right after
// fails. The writer looks again until the store answers, and writes nothing.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Fiber, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { serveVault } from "../src/proxy/vault.ts";
import { journalState } from "../src/team/managed-sign-in-status.ts";
import { readRenewalHolds } from "../src/team/renewal-holds.ts";
import { createRouteState, postgres } from "./team-postgres.ts";
import { configFor, directory, post } from "./team-vault-fixture.ts";
import {
  accountsNamed,
  countingStore,
  openWriter,
  pass,
  run,
  sealed,
} from "./vault-store-fixture.ts";

const minute = 60_000;
const accounts = accountsNamed(4);
const [renewed = "", ...others] = accounts;

type Store = ReturnType<typeof countingStore>;
type Pool = Effect.Success<ReturnType<typeof openWriter>>;

interface Hook {
  next?: (() => void) | undefined;
}

/** Does `next` once, right after the store has confirmed a save. */
const afterSave = (store: Store) => {
  const hook: Hook = {};
  return {
    hook,
    wrapped: {
      ...store,
      answer: (asked: Parameters<Store["answer"]>[0]) =>
        store.answer(asked).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (asked.functionId === "secrets::compare-and-set") {
                const { next: act } = hook;
                hook.next = undefined;
                act?.();
              }
            })
          )
        ),
    },
  };
};

/** A commit whose save is confirmed, and `broken` right after it. */
const saveThen = async (
  broken: (store: Store) => void,
  body: (at: {
    readonly commit: Fiber.Fiber<{ readonly status: number }>;
    readonly pool: Pool;
    readonly store: Store;
    readonly value: string;
  }) => Effect.Effect<void>
) => {
  await run(
    Effect.gen(function* serve() {
      const store = countingStore(accounts);
      const { hook, wrapped } = afterSave(store);
      const pool = yield* openWriter(accounts, wrapped);
      assert.equal(yield* pool.ready, true);
      yield* pool.inventory;
      yield* pass(5 * minute);
      assert.equal((yield* pool.claim(renewed)).status, 200);
      // The journal calls an account busy while its change is under way.
      pool.busy.add(renewed);
      let saved = false;
      hook.next = () => {
        saved = true;
        broken(store);
      };
      const value = sealed();
      const commit = yield* Effect.forkScoped(pool.commit(renewed, value));
      // The write crosses a real socket. Only then may time pass.
      yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => saved }));
      yield* body({ commit, pool, store, value });
      assert.equal(pool.outcomes.length, 2);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
};

const troubles = {
  "that one item can't be read": (store: Store) => {
    store.miss(renewed);
  },
  "the store is away": (store: Store) => {
    store.trouble("unreachable");
  },
  "the store's limit is used up": (store: Store) => {
    store.trouble("limited");
  },
} as const;
const cases = [
  "that one item can't be read",
  "the store is away",
  "the store's limit is used up",
] as const;

test.each(cases)(
  "a sign-in is saved, then %s: the account comes back with the store",
  async (trouble) => {
    await saveThen(troubles[trouble], ({ commit, pool, store, value }) =>
      Effect.gen(function* comeBack() {
        const { writes } = store.count;
        const spent = store.total();
        for (let step = 0; step < 30; step += 1) {
          assert.equal(yield* pool.ready, true, `minute ${step}`);
          assert.equal(yield* pool.use(renewed), false);
          for (const each of others) {
            assert.equal(yield* pool.use(each), true, each);
          }
          yield* pass(minute);
        }
        assert.equal(commit.pollUnsafe(), undefined);
        assert.ok(store.total() - spent < 60, `${store.total() - spent}`);
        store.miss(undefined);
        store.trouble(undefined);
        // A limit also leaves the store's own pause, of up to 32 minutes.
        for (let step = 0; step < 34 && pool.outcomes.length < 2; step += 1) {
          yield* pool.ready;
          yield* pass(minute);
        }
        assert.equal((yield* Fiber.join(commit)).status, 200);
        assert.deepEqual(pool.outcomes, ["refresh:applied", "refresh:applied"]);
        assert.equal(store.count.writes, writes);
        assert.equal(store.valueNow(renewed), value);
        // It took the write, so nobody may read that it takes none.
        assert.ok(!pool.states.includes("read_only"), pool.states.join(" "));
        pool.busy.delete(renewed);
        assert.equal(yield* pool.use(renewed), true);
        assert.equal(yield* pool.ready, true);
      })
    );
  }
);

test("a read that fails once costs seconds", async () => {
  await saveThen(
    troubles["that one item can't be read"],
    ({ commit, pool, store }) =>
      Effect.gen(function* blink() {
        yield* pass(500);
        store.miss(undefined);
        for (let second = 0; second < 10; second += 1) {
          yield* pool.ready;
          yield* pass(1000);
        }
        assert.equal((yield* Fiber.join(commit)).status, 200);
      })
  );
});

const other = sealed();
test.each([
  {
    what: "holds another sign-in",
    change: (store: Store) => {
      store.rotate(renewed, other, 1);
    },
  },
  {
    what: "has another reader",
    change: (store: Store) => {
      store.share(renewed, ["somebody"]);
    },
  },
])(
  "a record that $what after the save is in doubt at once, and later too",
  async ({ change }) => {
    const ends = async (later: boolean) => {
      await saveThen(
        (store) => {
          (later ? troubles["that one item can't be read"] : change)(store);
        },
        ({ commit, pool, store }) =>
          Effect.gen(function* changed() {
            const { writes } = store.count;
            if (later) {
              yield* pool.ready;
              yield* pass(3 * minute);
              assert.equal(commit.pollUnsafe(), undefined);
              store.miss(undefined);
              change(store);
              for (let step = 0; step < 10; step += 1) {
                yield* pool.ready;
                yield* pass(minute);
              }
            }
            const kept = store.valueNow(renewed);
            assert.equal((yield* Fiber.join(commit)).status, 403);
            assert.deepEqual(pool.outcomes, [
              "refresh:applied",
              "refresh:uncertain",
            ]);
            assert.equal(store.valueNow(renewed), kept);
            assert.equal(store.count.writes, writes);
          })
      );
    };
    await ends(false);
    await ends(true);
  }
);

test.each([
  { back: true, status: 200, outcome: "applied" },
  { back: false, status: 403, outcome: "uncertain" },
])(
  "a planned stop looks once more, with the store back: $back",
  async ({ back, status, outcome }) => {
    await saveThen(troubles["the store is away"], ({ commit, pool, store }) =>
      Effect.gen(function* stopping() {
        // Its own next look is still to come.
        yield* pass(minute);
        assert.equal(commit.pollUnsafe(), undefined);
        if (back) {
          store.trouble(undefined);
        }
        pool.stop();
        yield* pass(1000);
        assert.equal((yield* Fiber.join(commit)).status, status);
        assert.deepEqual(pool.outcomes, [
          "refresh:applied",
          `refresh:${outcome}`,
        ]);
      })
    );
  }
);

// On the real journal, which the alarm is read from.
const account = "one";
test("a store that stays away: no alarm for 90 minutes, then the one for a lost sign-in", async () => {
  await run(
    Effect.gen(function* stayAway() {
      yield* createLeaseTable;
      yield* createRouteState;
      const token = yield* acquire(randomUUID(), randomUUID(), minute);
      const store = countingStore([account]);
      const { hook, wrapped } = afterSave(store);
      const config = configFor(yield* directory);
      const audit = yield* accountAudit(token, {
        accounts: [account],
        drainMs: 200,
        liveHolds: () => Effect.succeed(0),
      });
      yield* serveVault({
        consumer: "pools",
        run: (task) => task,
        stopping: () => false,
        commitProof: () => (id) => `pool-v1.commit.${id}`,
        ttlMs: 30_000,
        audit,
        check: Effect.void,
        holds: () => Effect.void,
        socket: config.vaultSocket,
        key: Redacted.value(config.credentials),
        accounts: [account],
        expectedBackend: "counted",
        readiness: async () => await Promise.resolve(true),
      }).pipe(
        Effect.provide(testLayer({ name: "pools", intercept: wrapped.answer }))
      );
      const seen = Effect.all([
        journalState(token, account),
        readRenewalHolds(
          {
            token,
            slots: [
              {
                account,
                provider: "codex",
                service: false,
                inactive: false,
              },
            ],
            key: "key",
          },
          () => true
        ),
      ]);
      const claim = {
        expected: store.valueNow(account) ?? "",
        value: sealed(),
      };
      assert.equal(yield* post(config, claim, "claim"), 200);
      let saved = false;
      hook.next = () => {
        saved = true;
        store.trouble("unreachable");
      };
      const value = sealed();
      const commit = yield* Effect.forkScoped(
        post(config, { expected: claim.value, value }, "commit")
      );
      yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => saved }));
      for (let minutes = 0; minutes < 80; minutes += 10) {
        assert.deepEqual(
          yield* seen,
          ["storing", [{ slot: 0, kind: "renewing" }]],
          `minute ${minutes}`
        );
        yield* pass(10 * minute);
      }
      // Nobody can renew it a second time meanwhile.
      const again = { expected: value, value: sealed() };
      assert.equal(yield* post(config, again, "claim"), 403);
      yield* pass(11 * minute);
      assert.equal(yield* Fiber.join(commit), 403);
      const [state, holds] = yield* seen;
      assert.equal(state, "uncertain");
      assert.equal(holds?.length, 1);
      assert.match(holds?.[0]?.occurrence ?? "", /^[a-f0-9]{64}$/u);
      assert.equal(store.valueNow(account), value);
      // What the next writer knows the stored sign-in by.
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`SELECT claim_digest = 'pool-v1.commit.' || id::text AS kept FROM pool_account_audit`,
        [{ kept: true }]
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.provideMerge(postgres, TestClock.layer()))
    )
  );
});
