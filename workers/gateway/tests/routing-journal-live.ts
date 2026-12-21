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
import type { RouterOptions } from "../src/routing/types.ts";
import { proveManagedDrain } from "./routing-drain-live.ts";
import type { On } from "./routing-drain-live.ts";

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

const on =
  (context: Context.Context<SqlClient.SqlClient>): On =>
  (effect) =>
    Effect.provideContext(effect, context);

const start = (
  router: On,
  routes: readonly Route[],
  exclusions = true,
  admissionCheck?: RouterOptions["admissionCheck"]
) =>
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
    const checked = admissionCheck ? { ...options, admissionCheck } : options;
    const routing = makeRouter(
      exclusions
        ? { ...checked, grantExclusions: journalExclusions(options) }
        : checked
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

const reason = (
  failure: RoutingError | SqlError.SqlError | { readonly _tag: string }
) => (failure instanceof RoutingError ? failure.reason : failure._tag);

const main = Effect.scoped(
  Effect.gen(function* proofs() {
    const router = on(yield* Layer.build(pool("router")));
    const vault = on(yield* Layer.build(pool("vault")));

    yield* proveManagedDrain(
      router,
      vault,
      (accounts) =>
        start(
          router,
          accounts.map((name) => route(name))
        ),
      request
    );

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

    // E4: a table of the journal's name appears in an earlier search path
    // schema after the router found the real one. The vault holds the real
    // journal's lock, so the router's read waits; it creates the stand-in
    // and commits, and PostgreSQL resolves the waiting name again.
    {
      const late = `late_${randomUUID().replaceAll("-", "")}`;
      const admin = yield* router(SqlClient.SqlClient);
      yield* router(admin`CREATE SCHEMA ${admin(late)}`);
      const lateRouter = on(
        yield* Layer.build(
          pool("router-late", { search_path: `${late},public` })
        )
      );
      const { token, routing } = yield* start(router, [route("one")]);
      yield* vault(journal(token, "one", null));
      const locked = yield* Deferred.make<boolean>();
      const create = yield* Deferred.make<boolean>();
      const swap = yield* Effect.forkChild(
        vault(
          Effect.gen(function* appearLate() {
            const sql = yield* SqlClient.SqlClient;
            yield* sql.withTransaction(
              Effect.gen(function* underLock() {
                yield* sql`LOCK TABLE public.pool_account_audit IN ACCESS EXCLUSIVE MODE`;
                yield* Deferred.succeed(locked, true);
                yield* Deferred.await(create);
                yield* sql`CREATE TABLE ${sql(late)}.pool_account_audit
                  (LIKE public.pool_account_audit INCLUDING ALL)`;
              })
            );
          })
        )
      );
      yield* Deferred.await(locked);
      const admitting = yield* Effect.forkChild(
        Effect.flip(lateRouter(routing.admit(request, open)))
      );
      // PostgreSQL reports the router waiting for the real journal's lock.
      yield* vault(
        Effect.gen(function* waitForJournalLock() {
          const sql = yield* SqlClient.SqlClient;
          for (;;) {
            const rows = yield* sql`SELECT 1 FROM pg_locks l
              JOIN pg_stat_activity a ON a.pid = l.pid
              WHERE a.application_name = 'router-late' AND NOT l.granted
              AND l.relation = 'public.pool_account_audit'::regclass`;
            if (rows.length > 0) {
              return;
            }
            yield* Effect.yieldNow;
          }
        })
      ).pipe(Effect.timeout("10 seconds"));
      yield* Deferred.succeed(create, true);
      yield* Fiber.join(swap);
      const refused = yield* Fiber.join(admitting);
      assert.equal(reason(refused), "capacity");
      assert.deepEqual((yield* router(routing.snapshot)).streams, []);
      yield* router(admin`DROP SCHEMA ${admin(late)} CASCADE`);
      console.log(
        "PASS a journal of the same name created in an earlier schema after the check is never read"
      );
    }

    // A vault whose search path writes the journal in another schema than
    // the route state it locks is refused, and writes nothing.
    {
      const split = `split_${randomUUID().replaceAll("-", "")}`;
      const admin = yield* router(SqlClient.SqlClient);
      yield* router(admin`CREATE SCHEMA ${admin(split)}`);
      yield* router(
        admin`CREATE TABLE ${admin(split)}.pool_account_audit (LIKE public.pool_account_audit INCLUDING ALL)`
      );
      const splitVault = on(
        yield* Layer.build(
          pool("vault-split", { search_path: `${split},public` })
        )
      );
      const { token, routing } = yield* start(router, [route("one")]);
      const live = yield* router(routing.admit(request, open));
      const drained = yield* Effect.flip(
        splitVault(
          Effect.gen(function* drainIntoOtherSchema() {
            const sql = yield* SqlClient.SqlClient;
            return yield* sql.withTransaction(
              Effect.gen(function* underLock() {
                yield* check(token);
                const held = yield* liveHolds(token, "one");
                yield* journal(token, "one", null);
                return held;
              })
            );
          })
        )
      );
      assert.equal(reason(drained), "unavailable");
      const written = yield* router(
        admin`SELECT 1 FROM ${admin(split)}.pool_account_audit WHERE pool=${token.pool}`
      );
      assert.equal(written.length, 0);
      // The same vault on the shared search path counts the hold.
      const counted = yield* vault(
        Effect.gen(function* countShared() {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql.withTransaction(liveHolds(token, "one"));
        })
      );
      assert.equal(counted, 1);
      yield* router(routing.finish(live, { kind: "never_dispatched" }));
      yield* router(admin`DROP SCHEMA ${admin(split)} CASCADE`);
      console.log(
        "PASS a vault whose journal is in another schema than the route state it locks is refused and writes nothing"
      );
    }

    // A route state and a journal that appear in an earlier search path
    // schema after the router locked the real row: the feed would find the
    // pair beside each other, but this transaction locked neither.
    {
      const early = `early_${randomUUID().replaceAll("-", "")}`;
      const admin = yield* router(SqlClient.SqlClient);
      yield* router(admin`CREATE SCHEMA ${admin(early)}`);
      const earlyRouter = on(
        yield* Layer.build(
          pool("router-early", { search_path: `${early},public` })
        )
      );
      let gate: Effect.Effect<void> | undefined;
      const { token, routing } = yield* start(
        router,
        [route("one")],
        true,
        Effect.suspend(() => gate ?? Effect.void)
      );
      yield* vault(journal(token, "one", null));
      gate = vault(
        Effect.gen(function* appearUnlocked() {
          const sql = yield* SqlClient.SqlClient;
          yield* sql.withTransaction(
            Effect.gen(function* bothTables() {
              yield* sql`CREATE TABLE ${sql(early)}.gateway_route_state
                (LIKE public.gateway_route_state INCLUDING ALL)`;
              yield* sql`CREATE TABLE ${sql(early)}.pool_account_audit
                (LIKE public.pool_account_audit INCLUDING ALL)`;
            })
          );
        })
      ).pipe(Effect.orDie);
      const refused = yield* Effect.flip(
        earlyRouter(routing.admit(request, open))
      );
      gate = undefined;
      assert.equal(reason(refused), "unavailable");
      assert.deepEqual((yield* router(routing.snapshot)).streams, []);
      yield* router(admin`DROP SCHEMA ${admin(early)} CASCADE`);
      console.log(
        "PASS a route state and journal created after the router's lock are refused"
      );
    }

    // Colocated tables in a schema whose name needs quoting route as in
    // public: an open row excludes its account, a resolved one does not.
    {
      const name = `Odd."Dot.ted ${randomUUID().slice(0, 8)}`;
      const quoted = `"${name.replaceAll('"', '""')}"`;
      const admin = yield* router(SqlClient.SqlClient);
      yield* router(admin`CREATE SCHEMA ${admin.literal(quoted)}`);
      const odd = on(
        yield* Layer.build(pool("router-odd", { search_path: quoted }))
      );
      const listed = [route("one"), route("two")];
      const { token, routing } = yield* start(odd, listed);
      yield* odd(journal(token, "one", null));
      const first = yield* odd(routing.admit(request, open));
      assert.equal(first.account, "two");
      const held = yield* odd(
        Effect.gen(function* countOdd() {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql.withTransaction(liveHolds(token, "two"));
        })
      );
      assert.equal(held, 1);
      const sql = yield* odd(SqlClient.SqlClient);
      yield* odd(
        sql`UPDATE pool_account_audit SET outcome='applied', resolved_at=clock_timestamp() WHERE pool=${token.pool}`
      );
      // Only "one" is listed now, so admission proves its row released it.
      listed.pop();
      const second = yield* odd(routing.admit(request, open));
      assert.equal(second.account, "one");
      yield* odd(routing.finish(first, { kind: "never_dispatched" }));
      yield* odd(routing.finish(second, { kind: "never_dispatched" }));
      yield* router(admin`DROP SCHEMA ${admin.literal(quoted)} CASCADE`);
      console.log(
        "PASS colocated tables in a schema whose name needs quoting exclude and release as in public"
      );
    }
  })
);

await Effect.runPromise(main);
