// Run against a disposable loopback PostgreSQL only, with synthetic data:
// ROUTING_PG_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres \
//   pnpm exec node workers/gateway/tests/routing-journal-live.ts
// Two connection pools stand in for the router and the vault. Every pool
// name is random; tables are created if missing and rows are left behind.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Deferred, Effect, Fiber, Layer, Redacted } from "effect";
import type { Context } from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import type { Route } from "pool-routing";

import { accountAudit, journalExclusions } from "../src/proxy/account-audit.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { RoutingError, makeRouter } from "../src/routing/router.ts";
import type { Principal, Request } from "../src/routing/router.ts";

const url = new URL(process.env.ROUTING_PG_URL ?? "");
assert.equal(url.hostname, "127.0.0.1", "loopback PostgreSQL only");
const pool = (name: string, startupParameters?: Record<string, string>) =>
  PgClient.layer({
    url: Redacted.make(url.href),
    applicationName: name,
    maxConnections: 2,
    startupParameters,
  });

const reading = Date.now();
const route = (account: string, provider = "lab"): Route => ({
  provider,
  model: "version",
  account,
  aliases: [],
  restriction: null,
  connected: true,
  healthy: true,
  observedAt: reading,
  maxStreams: 4,
  billing: "quota",
  windows: [
    {
      bucket: `bucket-${account}`,
      unit: "requests",
      kind: "quota",
      shared: false,
      observedAt: reading,
      resetAt: reading + 590_000,
      periodMs: 600_000,
      limit: 100,
      remaining: 100,
    },
  ],
});
const who: Principal = {
  caller: "caller",
  credential: "credential",
  team: "team",
  admin: false,
  maxConcurrent: 8,
  expiresAt: reading + 600_000,
  entitlements: [],
};
const request: Request = {
  principal: who,
  verify: Effect.succeed(who),
  provider: "lab",
  model: "version",
  estimate: { requests: 1 },
};
const open = () => Effect.void;

type On = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) => Effect.Effect<A, E>;
const on =
  (context: Context.Context<SqlClient.SqlClient>): On =>
  (effect) =>
    Effect.provideContext(effect, context);

const start = (router: On, routes: readonly Route[], exclusions = true) =>
  Effect.gen(function* openRouter() {
    const token: Generation = yield* router(
      Effect.gen(function* lease() {
        yield* createLeaseTable;
        return yield* acquire(`pool-${randomUUID()}`, randomUUID(), 600_000);
      })
    );
    yield* router(accountAudit(token));
    const options = {
      pool: token.pool,
      generation: token.generation,
      check: check(token),
      key: Redacted.make(randomUUID() + randomUUID()),
      inventory: Effect.succeed(routes),
      maxQueue: 4,
      maxWaitMs: 10_000,
      pinMs: 300_000,
      maxAgeMs: 120_000,
    };
    const routing = makeRouter(
      exclusions
        ? { ...options, grantExclusions: journalExclusions(options) }
        : options
    );
    yield* router(routing.initialize);
    yield* router(routing.recover);
    return { token, routing, options };
  });

const journal = (token: Generation, account: string, outcome: string | null) =>
  Effect.gen(function* writeRow() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation,outcome,resolved_at)
      VALUES(${randomUUID()},${token.pool},${token.generation},${account},'refresh',${outcome},
      ${outcome === null ? null : new Date()})`;
  });

const reason = (failure: RoutingError | SqlError.SqlError) =>
  failure instanceof RoutingError ? failure.reason : failure._tag;

const main = Effect.scoped(
  Effect.gen(function* proofs() {
    const router = on(yield* Layer.build(pool("router")));
    const vault = on(yield* Layer.build(pool("vault")));

    // The journal predicate: open and uncertain rows exclude, others do not.
    {
      const { token, routing } = yield* start(router, [
        route("one"),
        route("two"),
      ]);
      yield* vault(journal(token, "one", null));
      assert.equal(
        (yield* router(routing.admit(request, open))).account,
        "two"
      );
      const sql = yield* router(SqlClient.SqlClient);
      yield* router(
        sql`UPDATE pool_account_audit SET outcome='uncertain', resolved_at=clock_timestamp()
          WHERE pool=${token.pool} AND account='one'`
      );
      assert.equal(
        (yield* router(routing.admit(request, open))).account,
        "two"
      );
      yield* router(
        sql`UPDATE pool_account_audit SET reconciled_at=clock_timestamp() WHERE pool=${token.pool}`
      );
      yield* vault(journal(token, "two", "applied"));
      // Stands for an abandoned drain: resolved, nothing sent.
      yield* vault(journal(token, "two", "denied"));
      const both = yield* router(routing.snapshot);
      assert.equal(both.streams.length, 1);
      assert.equal(
        (yield* router(routing.admit(request, open))).account,
        "one"
      );
      console.log(
        "PASS open and uncertain rows exclude; reconciled, applied and denied rows do not"
      );
    }

    // The vault's lock serializes against an admission: a turn that waits
    // behind the draining intent sees it and is refused.
    {
      const { token, routing } = yield* start(router, [route("one")]);
      const live = yield* router(routing.admit(request, open));
      yield* router(routing.checkDispatch(live, who, "version"));
      const locked = yield* Deferred.make<number>();
      const commit = yield* Deferred.make<boolean>();
      const intent = yield* Effect.forkChild(
        vault(
          Effect.gen(function* drainIntent() {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql.withTransaction(
              Effect.gen(function* underLock() {
                yield* check(token);
                const held = yield* liveHolds(token, "one");
                yield* journal(token, "one", null);
                yield* Deferred.succeed(locked, held);
                yield* Deferred.await(commit);
                yield* check(token);
                return held;
              })
            );
          })
        )
      );
      assert.equal(yield* Deferred.await(locked), 1);
      const admitting = yield* Effect.forkChild(
        Effect.flip(router(routing.admit(request, open)))
      );
      // PostgreSQL itself reports the router's backend waiting on a lock.
      yield* vault(
        Effect.gen(function* waitForLockWait() {
          const sql = yield* SqlClient.SqlClient;
          for (;;) {
            const rows = yield* sql`SELECT 1 FROM pg_stat_activity
              WHERE application_name = 'router' AND wait_event_type = 'Lock'`;
            if (rows.length > 0) {
              return;
            }
            yield* Effect.yieldNow;
          }
        })
      ).pipe(Effect.timeout("10 seconds"));
      assert.equal(
        admitting.pollUnsafe(),
        undefined,
        "admission waits for the lock"
      );
      yield* Deferred.succeed(commit, true);
      assert.equal(yield* Fiber.join(intent), 1);
      assert.equal(reason(yield* Fiber.join(admitting)), "capacity");
      const send = yield* Effect.flip(
        router(routing.checkDispatch(live, who, "version"))
      );
      assert.equal(reason(send), "capacity");
      yield* router(routing.finish(live, { kind: "completed" }));
      const settled = yield* vault(
        Effect.gen(function* recount() {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql.withTransaction(liveHolds(token, "one"));
        })
      );
      assert.equal(settled, 0);
      console.log(
        "PASS a draining intent waits for the pool lock, then refuses the waiting turn"
      );
    }

    // Refusals: no transaction, another generation, a missing journal.
    {
      const { token, routing } = yield* start(router, [route("one")]);
      const bare = yield* Effect.flip(vault(liveHolds(token, "one")));
      assert.equal(reason(bare), "unavailable");
      const stale = yield* Effect.flip(
        vault(
          Effect.gen(function* otherGeneration() {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql.withTransaction(
              liveHolds({ ...token, generation: token.generation + 1 }, "one")
            );
          })
        )
      );
      assert.equal(reason(stale), "unavailable");
      const ticket = yield* router(routing.admit(request, open));
      const sql = yield* router(SqlClient.SqlClient);
      yield* router(
        sql`ALTER TABLE pool_account_audit RENAME TO pool_account_audit_away`
      );
      const closed = yield* Effect.flip(router(routing.admit(request, open)));
      const blocked = yield* Effect.flip(
        router(routing.checkDispatch(ticket, who, "version"))
      );
      yield* router(routing.finish(ticket, { kind: "interrupted" }));
      yield* router(
        sql`ALTER TABLE pool_account_audit_away RENAME TO pool_account_audit`
      );
      assert.deepEqual(
        [reason(closed), reason(blocked)],
        ["unavailable", "unavailable"]
      );
      assert.deepEqual((yield* router(routing.snapshot)).streams, []);
      console.log(
        "PASS refusals outside a transaction, for another generation and without a journal"
      );
    }

    // A hold on one provider counts for the account, and a journal row
    // blocks the account on every provider.
    {
      const { token, routing } = yield* start(router, [
        route("one"),
        route("one", "other"),
      ]);
      const elsewhere = yield* router(
        routing.admit({ ...request, provider: "other" }, open)
      );
      assert.deepEqual(
        [elsewhere.provider, elsewhere.account],
        ["other", "one"]
      );
      const count = yield* vault(
        Effect.gen(function* countBoth() {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql.withTransaction(liveHolds(token, "one"));
        })
      );
      assert.equal(count, 1);
      yield* vault(journal(token, "one", null));
      for (const provider of ["lab", "other"]) {
        const refused = yield* Effect.flip(
          router(routing.admit({ ...request, provider }, open))
        );
        assert.equal(reason(refused), "capacity");
      }
      yield* router(routing.finish(elsewhere, { kind: "completed" }));
      console.log(
        "PASS holds count per account and a row blocks every provider"
      );
    }

    // REPEATABLE READ and SERIALIZABLE take their snapshot before the lock
    // wait and would read the journal without a row committed meanwhile, so
    // both the feed and the count refuse them. So does a pool whose routers
    // never read exclusions.
    {
      for (const level of ["repeatable read", "serializable"]) {
        const stale = on(
          yield* Layer.build(
            pool(`router-${level.replace(" ", "-")}`, {
              default_transaction_isolation: level,
            })
          )
        );
        const { token, routing } = yield* start(router, [route("one")]);
        const refused = yield* Effect.flip(stale(routing.admit(request, open)));
        assert.equal(reason(refused), "unavailable", level);
        const counted = yield* Effect.flip(
          stale(
            Effect.gen(function* countUnderSnapshot() {
              const sql = yield* SqlClient.SqlClient;
              return yield* sql.withTransaction(liveHolds(token, "one"));
            })
          )
        );
        assert.equal(reason(counted), "unavailable", level);
        assert.deepEqual((yield* router(routing.snapshot)).streams, []);
      }
      // A search path that finds another schema's empty journal first.
      const admin = yield* router(SqlClient.SqlClient);
      yield* router(admin`CREATE SCHEMA IF NOT EXISTS shadow`);
      yield* router(
        admin`CREATE TABLE IF NOT EXISTS shadow.pool_account_audit (LIKE public.pool_account_audit INCLUDING ALL)`
      );
      const shadowed = on(
        yield* Layer.build(
          pool("router-shadow", { search_path: "shadow,public" })
        )
      );
      const drained = yield* start(router, [route("one")]);
      yield* vault(journal(drained.token, "one", null));
      const hidden = yield* Effect.flip(
        shadowed(drained.routing.admit(request, open))
      );
      assert.equal(reason(hidden), "unavailable");
      const plain = yield* start(router, [route("one")], false);
      const unmarked = yield* Effect.flip(
        vault(
          Effect.gen(function* countUnmarked() {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql.withTransaction(liveHolds(plain.token, "one"));
          })
        )
      );
      assert.equal(reason(unmarked), "unavailable");
      console.log(
        "PASS REPEATABLE READ, SERIALIZABLE, a shadowing search path and a pool without exclusions are refused"
      );
    }
  })
);

await Effect.runPromise(main);
