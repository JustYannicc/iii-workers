// Run against a disposable loopback PostgreSQL only, with synthetic data:
// ROUTING_PG_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres \
//   pnpm exec node workers/gateway/tests/grant-drain-live.ts
// A grant drain and a vault drain on one account at once, through the real
// router and routing's own `liveHolds`, each on its own connection pool,
// while a third pool keeps trying to admit. Every pool name is random;
// each run creates two databases and leaves them behind.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Fiber, Layer, Redacted } from "effect";
import type { Context } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import type { Route } from "pool-routing";
import {
  abandonGrantAttempt,
  drainGrantAttempt,
  migrateGrantStore,
  sweepGrantDrains,
} from "watch/grants";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { DrainTimeout } from "../src/proxy/account-drain.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { RoutingError, makeRouter } from "../src/routing/router.ts";
import type { Principal, Request } from "../src/routing/router.ts";
import { wireGrants } from "../src/team/grant-wiring.ts";
import { managedExclusions } from "../src/team/managed-recovery.ts";
import { grantInput } from "./team-grant-fixture.ts";

const url = new URL(process.env.ROUTING_PG_URL ?? "");
assert.equal(url.hostname, "127.0.0.1", "loopback PostgreSQL only");
const connect = (
  name: string,
  as?: {
    readonly user?: string;
    readonly database: string;
    readonly schema: string;
  }
) => {
  const address = new URL(url.href);
  if (as) {
    address.username = as.user ?? address.username;
    address.pathname = `/${as.database}`;
  }
  return PgClient.layer({
    url: Redacted.make(address.href),
    applicationName: name,
    maxConnections: 2,
    ...(as && { startupParameters: { search_path: as.schema } }),
  });
};
type On = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) => Effect.Effect<A, E>;
const on =
  (context: Context.Context<SqlClient.SqlClient>): On =>
  (effect) =>
    Effect.provideContext(effect, context);

const account = "slot-one";
const ROUNDS = 24;
const reading = Date.now();
const route: Route = {
  provider: "lab",
  model: "version",
  account,
  aliases: [],
  restriction: null,
  connected: true,
  healthy: true,
  observedAt: reading,
  maxStreams: 8,
  billing: "quota",
  windows: [
    {
      bucket: "bucket",
      unit: "requests",
      kind: "quota",
      shared: false,
      observedAt: reading,
      resetAt: reading + 590_000,
      periodMs: 600_000,
      limit: 1000,
      remaining: 1000,
    },
  ],
};
const who: Principal = {
  caller: "caller",
  credential: "credential",
  team: "team",
  admin: false,
  maxConcurrent: 64,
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

// Waits until a drain's row has committed.
const begun = (query: Effect.Effect<readonly { ok: boolean }[], unknown>) =>
  Effect.gen(function* waitForRow() {
    for (;;) {
      const [row] = yield* query;
      if (row?.ok === true) {
        return;
      }
      yield* Effect.yieldNow;
    }
  }).pipe(Effect.timeout(10_000));

const round = (
  router: On,
  vault: On,
  grant: On,
  index: number,
  settle: boolean
) =>
  Effect.gen(function* bothDrains() {
    const drainMs = settle ? 20_000 : 1500;
    const token = yield* router(
      Effect.gen(function* lease() {
        yield* createLeaseTable;
        return yield* acquire(`pool-${randomUUID()}`, randomUUID(), 600_000);
      })
    );
    // In `recover`'s order: grants, journal, router, initialize, recovery.
    const grants = yield* router(
      wireGrants(token, { accounts: [account], drainMs })
    );
    assert.ok(grants.drain);
    const audit = yield* vault(
      accountAudit(token, { accounts: [account], liveHolds, drainMs })
    );
    const options = { pool: token.pool, generation: token.generation };
    const routing = makeRouter({
      grantExclusions: yield* managedExclusions(token, options, grants.feed),
      ...options,
      check: check(token),
      key: Redacted.make(randomUUID() + randomUUID()),
      inventory: Effect.succeed([route]),
      maxQueue: 8,
      maxWaitMs: 10_000,
      pinMs: 300_000,
      maxAgeMs: 120_000,
    });
    yield* router(routing.initialize);
    yield* router(grants.recover);
    yield* router(routing.recover);

    const live = yield* router(routing.admit(request, open));
    yield* router(routing.checkDispatch(live, who, "version"));
    let swaps = 0;
    const swap = Effect.sync(() => {
      swaps += 1;
      return "applied" as const;
    });
    const vaultDrain = vault(
      Effect.result(audit.perform(account, "account.sign_in", swap))
    );
    const grantDrain = grant(
      Effect.result(
        drainGrantAttempt(
          token,
          grants.drain,
          grantInput(randomUUID()),
          Date.now
        )
      )
    );
    const sql = yield* router(SqlClient.SqlClient);
    const vaultBegun = router(sql<{ ok: boolean }>`SELECT EXISTS (
      SELECT 1 FROM pool_account_audit
      WHERE pool = ${token.pool} AND phase = 'draining') AS ok`);
    const grantBegun = router(sql<{ ok: boolean }>`SELECT EXISTS (
      SELECT 1 FROM watch_grant_attempts
      WHERE pool = ${token.pool} AND state = 'draining') AS ok`);
    // Admissions from the router's connections. One that commits after a
    // drain's row is what this proves cannot happen: a success makes `flip`
    // fail the round with its ticket.
    const refusals = (n: number) =>
      Effect.forEach(
        Array.from({ length: n }),
        () =>
          router(
            Effect.flip(routing.admit(request, open)).pipe(
              Effect.map((failure) =>
                failure instanceof RoutingError ? failure.reason : "other"
              )
            )
          ),
        { concurrency: 2 }
      );
    const holds = router(sql.withTransaction(liveHolds(options, account)));
    // Alternate which drain starts first. Once its row has committed, the
    // second starts while admissions keep coming: none may commit between
    // the two drains or while either still drains.
    const inOrder = <A, B, E, F>(
      first: Effect.Effect<A, E>,
      firstBegun: Effect.Effect<unknown, unknown>,
      second: Effect.Effect<B, F>,
      secondBegun: Effect.Effect<unknown, unknown>
    ) =>
      Effect.gen(function* startBoth() {
        const one = yield* Effect.forkChild(first);
        yield* firstBegun;
        const racing = yield* Effect.forkChild(refusals(12));
        const two = yield* Effect.forkChild(second);
        yield* secondBegun;
        return { one, two, raced: yield* Fiber.join(racing) };
      });
    const { vaultFiber, grantFiber, raced } =
      index % 2 === 0
        ? yield* inOrder(
            vaultDrain,
            begun(vaultBegun),
            grantDrain,
            begun(grantBegun)
          ).pipe(
            Effect.map(({ one, two, raced: r }) => ({
              vaultFiber: one,
              grantFiber: two,
              raced: r,
            }))
          )
        : yield* inOrder(
            grantDrain,
            begun(grantBegun),
            vaultDrain,
            begun(vaultBegun)
          ).pipe(
            Effect.map(({ one, two, raced: r }) => ({
              vaultFiber: two,
              grantFiber: one,
              raced: r,
            }))
          );
    const after = yield* refusals(12);
    for (const reason of [...raced, ...after]) {
      assert.equal(reason, "capacity");
    }
    assert.equal(yield* holds, 1);
    assert.equal(swaps, 0);

    if (settle) {
      yield* router(routing.finish(live, { kind: "completed" }));
    }
    // A deadlock between the drains would hold both past their bounds.
    const bound = Effect.timeout(drainMs + 5000);
    const vaultEnd = yield* Fiber.join(vaultFiber).pipe(bound);
    const grantEnd = yield* Fiber.join(grantFiber).pipe(bound);
    assert.ok(grantEnd._tag === "Success", String(grantEnd));
    if (settle) {
      assert.equal(vaultEnd._tag, "Success");
      assert.equal(swaps, 1);
      assert.equal(grantEnd.success.kind, "prepared");
      // Prepared still keeps the account out. No redemption is wired, so
      // the attempt is given up.
      assert.deepEqual(yield* refusals(1), ["capacity"]);
      yield* grant(
        abandonGrantAttempt(token, grantEnd.success.attempt, Date.now())
      );
    } else {
      assert.ok(
        vaultEnd._tag === "Failure" && vaultEnd.failure instanceof DrainTimeout
      );
      assert.equal(swaps, 0);
      assert.equal(grantEnd.success.kind, "abandoned");
    }
    const next = yield* router(routing.admit(request, open));
    assert.equal(next.account, account);
    yield* router(routing.finish(next, { kind: "never_dispatched" }));
    if (!settle) {
      yield* router(routing.finish(live, { kind: "completed" }));
    }
  });

// A writer whose role owns none of the grant tables: the grants TEAM.md
// lists are enough to start, admit, recover and sweep, and without UPDATE on
// the attempts startup refuses.
const leastPrivilege = (server: On) =>
  Effect.scoped(
    Effect.gen(function* routerRole() {
      const root = yield* server(SqlClient.SqlClient);
      const id = randomUUID().replaceAll("-", "");
      // Its own database: a store in any other schema would refuse startup.
      const database = `grants_${id}`;
      const schema = `grants_${id}`;
      const user = `grant_router_${id}`;
      yield* server(root`CREATE DATABASE ${root(database)}`);
      yield* server(root`CREATE ROLE ${root(user)} LOGIN`);
      const owner = on(
        yield* Layer.build(connect("owner", { database, schema }))
      );
      const admin = yield* owner(SqlClient.SqlClient);
      yield* owner(admin`CREATE SCHEMA ${admin(schema)}`);
      yield* owner(
        admin`GRANT USAGE, CREATE ON SCHEMA ${admin(schema)} TO ${admin(user)}`
      );
      yield* owner(migrateGrantStore);
      const table = (name: string) => admin`${admin(schema)}.${admin(name)}`;
      yield* owner(
        admin`GRANT SELECT ON ${table("watch_grant_attempts")} TO ${admin(user)}`
      );
      yield* owner(
        admin`GRANT SELECT, INSERT, UPDATE ON ${table("watch_grant_feed")} TO ${admin(user)}`
      );
      const writer = on(
        yield* Layer.build(connect("router-role", { user, database, schema }))
      );
      const start = Effect.gen(function* startWriter() {
        yield* createLeaseTable;
        const token = yield* acquire(
          `pool-${randomUUID()}`,
          randomUUID(),
          600_000
        );
        const grants = yield* wireGrants(token, {
          accounts: [account],
          drainMs: 90_000,
        });
        yield* accountAudit(token, {
          accounts: [account],
          liveHolds,
          drainMs: 90_000,
        });
        const options = { pool: token.pool, generation: token.generation };
        const routing = makeRouter({
          grantExclusions: yield* managedExclusions(
            token,
            options,
            grants.feed
          ),
          ...options,
          check: check(token),
          key: Redacted.make(randomUUID() + randomUUID()),
          inventory: Effect.succeed([route]),
          maxQueue: 8,
          maxWaitMs: 10_000,
          pinMs: 300_000,
          maxAgeMs: 120_000,
        });
        yield* routing.initialize;
        yield* grants.recover;
        yield* routing.recover;
        return { token, routing };
      });
      // Twice, so the second runs with everything the first created.
      assert.equal(yield* writer(Effect.isFailure(start)), true);
      assert.equal(yield* writer(Effect.isFailure(start)), true);
      yield* owner(
        admin`GRANT UPDATE ON ${table("watch_grant_attempts")} TO ${admin(user)}`
      );
      const { token, routing } = yield* writer(start);
      const ticket = yield* writer(routing.admit(request, open));
      assert.equal(ticket.account, account);
      yield* writer(routing.finish(ticket, { kind: "never_dispatched" }));
      // A drain of this generation past its bound, whose waiter stopped.
      yield* owner(admin`INSERT INTO ${table("watch_grant_attempts")} (
          attempt_id, pool, generation, account_id, grant_id, provider, state,
          created_at, updated_at, drain_deadline, before_state, expected_state
        ) VALUES (
          ${randomUUID()}, ${token.pool}, ${token.generation}, ${account}, 'grant',
          'synthetic-provider', 'draining', 0, 0, pg_catalog.clock_timestamp(),
          '{"remainingGrantCount":1,"windows":[]}', '{"remainingGrantCount":0,"windows":[]}'
        )`);
      assert.deepEqual(
        yield* writer(Effect.flip(routing.admit(request, open))).pipe(
          Effect.map((failure) => failure.reason)
        ),
        "capacity"
      );
      yield* writer(sweepGrantDrains(token, Date.now()));
      const again = yield* writer(routing.admit(request, open));
      yield* writer(routing.finish(again, { kind: "never_dispatched" }));
      console.log(
        "PASS a router role with SELECT on the attempts, SELECT, INSERT and UPDATE on the feed, and UPDATE on the attempts starts, admits, recovers and sweeps; without UPDATE on the attempts it does not start"
      );
    })
  );

const main = Effect.scoped(
  Effect.gen(function* proofs() {
    const server = on(yield* Layer.build(connect("server")));
    yield* leastPrivilege(server);
    // A fresh database: a grant store left in another schema refuses startup.
    const root = yield* server(SqlClient.SqlClient);
    const database = `rounds_${randomUUID().replaceAll("-", "")}`;
    yield* server(root`CREATE DATABASE ${root(database)}`);
    const at = { database, schema: "public" };
    const router = on(yield* Layer.build(connect("router", at)));
    const vault = on(yield* Layer.build(connect("vault", at)));
    const grant = on(yield* Layer.build(connect("grant", at)));
    // The operator creates the store once, as the table owner.
    yield* router(migrateGrantStore);
    for (let index = 0; index < ROUNDS; index += 1) {
      const settle = index % 3 !== 2;
      yield* round(router, vault, grant, index, settle);
      console.log(`round ${index} ${settle ? "settled" : "timed out"}`);
    }
    console.log(
      `PASS ${ROUNDS} rounds: a grant drain and a vault drain on one account, each order first, never deadlocked, let no admission in between them or while either drained, and each ended applied, prepared or abandoned`
    );
  })
);

await Effect.runPromise(main);
