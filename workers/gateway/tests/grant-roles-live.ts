// Run by grant-drain-live.ts on a disposable database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import {
  abandonGrantAttempt,
  drainGrantAttempt,
  migrateGrantStore,
  sweepGrantDrains,
} from "watch/grants";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { GrantBlocked } from "../src/proxy/grant-check.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { makeRouter } from "../src/routing/router.ts";
import { wireGrants } from "../src/team/grant-wiring.ts";
import { managedExclusions } from "../src/team/managed-recovery.ts";
import { connect, on, route, request, open } from "./grant-live-fixture.ts";
import type { On } from "./grant-live-fixture.ts";
import { account, grantInput } from "./team-grant-fixture.ts";

// A writer whose role owns none of the grant tables: the grants TEAM.md
// lists are enough to start, admit, recover and sweep, and without UPDATE on
// the attempts startup refuses.
export const leastPrivilege = (server: On) =>
  Effect.scoped(
    Effect.gen(function* routerRole() {
      const root = yield* server(SqlClient.SqlClient);
      const id = randomUUID().replaceAll("-", "");
      // Its own database: a store in any other schema would refuse startup.
      const database = `grants_${id}`;
      const schema = `grants_${id}`;
      const user = `grant_router_${id}`;
      yield* server(root`CREATE DATABASE ${root(database)}`);
      yield* server(root`CREATE ROLE ${root(user)} NOLOGIN`);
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
        const audit = yield* accountAudit(token, {
          grantPhases: grants.phases,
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
        assert.ok(grants.drain);
        return { token, routing, audit, drain: grants.drain };
      });
      // Twice, so the second runs with everything the first created.
      assert.equal(yield* writer(Effect.isFailure(start)), true);
      assert.equal(yield* writer(Effect.isFailure(start)), true);
      yield* owner(
        admin`GRANT UPDATE ON ${table("watch_grant_attempts")} TO ${admin(user)}`
      );
      const { token, routing, audit, drain } = yield* writer(start);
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
      const swap = audit.perform(
        account,
        "account.sign_in",
        Effect.succeed("applied")
      );
      yield* owner(
        admin`REVOKE SELECT ON ${table("watch_grant_attempts")} FROM ${admin(user)}`
      );
      const blocked = yield* writer(Effect.flip(swap));
      assert.ok(blocked instanceof GrantBlocked);
      assert.equal(blocked.reason, "store_unavailable");
      yield* owner(
        admin`GRANT SELECT ON ${table("watch_grant_attempts")} TO ${admin(user)}`
      );
      yield* writer(swap);

      // A separate drain role needs UPDATE for lease and route row locks,
      // and only SELECT on the vault journal. Run the actual drain both ways.
      const reader = `grant_drain_${id}`;
      yield* server(root`CREATE ROLE ${root(reader)} NOLOGIN`);
      yield* owner(
        admin`GRANT USAGE ON SCHEMA ${admin(schema)} TO ${admin(reader)}`
      );
      yield* owner(
        admin`GRANT SELECT, UPDATE ON pool_leases, gateway_route_state TO ${admin(reader)}`
      );
      yield* owner(admin`GRANT SELECT ON watch_grant_feed TO ${admin(reader)}`);
      yield* owner(
        admin`GRANT SELECT, INSERT, UPDATE ON watch_grant_attempts TO ${admin(reader)}`
      );
      yield* owner(
        admin`GRANT SELECT, INSERT ON watch_grant_decisions TO ${admin(reader)}`
      );
      const coordinator = on(
        yield* Layer.build(
          connect("coordinator", { user: reader, database, schema })
        )
      );
      const attempt = drainGrantAttempt(
        token,
        drain,
        grantInput(randomUUID()),
        Date.now
      );
      assert.equal(
        (yield* coordinator(Effect.flip(attempt))).reason,
        "journal_unavailable"
      );
      yield* owner(
        admin`GRANT SELECT ON pool_account_audit TO ${admin(reader)}`
      );
      const result = yield* coordinator(attempt);
      assert.equal(result.kind, "prepared");
      const held = yield* writer(Effect.flip(swap));
      assert.ok(held instanceof GrantBlocked);
      assert.equal(held.reason, "grant_open");
      yield* coordinator(
        abandonGrantAttempt(token, result.attempt, Date.now())
      );
      yield* writer(swap);
      console.log(
        "PASS removing SELECT from either role blocks its operation, restoring it permits retry"
      );
      console.log(
        "PASS a router role with SELECT on the attempts, SELECT, INSERT and UPDATE on the feed, and UPDATE on the attempts starts, admits, recovers and sweeps; without UPDATE on the attempts it does not start"
      );
    })
  );
