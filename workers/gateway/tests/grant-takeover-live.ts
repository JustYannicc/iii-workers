// Same disposable loopback setup as grant-drain-live.ts. Kill a writer with
// each durable phase in a separate pool, then recover on a fresh connection.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
  LeaseLost,
} from "iii-effect-adapters/generation";
import {
  abandonGrantAttempt,
  drainGrantAttempt,
  migrateGrantStore,
} from "watch/grants";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { GrantBlocked } from "../src/proxy/grant-check.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { makeRouter } from "../src/routing/router.ts";
import { wireGrants } from "../src/team/grant-wiring.ts";
import { managedExclusions } from "../src/team/managed-recovery.ts";
import { connect, open, request, route } from "./grant-live-fixture.ts";
import { account, grantInput } from "./team-grant-fixture.ts";

const cases = [
  ["draining", null],
  ["prepared", null],
  ["started", null],
  ["pending_reconciliation", null],
  ["uncertain", null],
  ["quarantined", null],
  [null, "draining"],
  [null, "pending"],
  [null, "claimed"],
  [null, "draining_claim"],
  [null, "uncertain"],
  ["started", "pending"],
] as const;

const start = (pool: string, owner: string) =>
  Effect.gen(function* writer() {
    const token = yield* acquire(pool, owner, 600_000);
    const options = { accounts: [account], drainMs: 5000 };
    const grants = yield* wireGrants(token, options);
    assert.ok(grants.drain);
    const drain = { ...options, grantPhases: grants.phases, liveHolds };
    const audit = yield* accountAudit(token, drain);
    const router = makeRouter({
      pool,
      generation: token.generation,
      check: check(token),
      grantExclusions: yield* managedExclusions(token, token, grants.feed),
      key: Redacted.make(pool),
      inventory: Effect.succeed([route]),
      maxQueue: 8,
      maxWaitMs: 10_000,
      pinMs: 300_000,
      maxAgeMs: 120_000,
    });
    yield* router.initialize;
    yield* grants.recover;
    yield* router.recover;
    return {
      router,
      swap: audit.perform(
        account,
        "account.sign_in",
        Effect.succeed("applied")
      ),
      grant: drainGrantAttempt(
        token,
        grants.drain,
        grantInput(randomUUID()),
        Date.now
      ),
      token,
    };
  });

const held = (
  writer: Effect.Success<ReturnType<typeof start>>,
  byGrant: boolean,
  bySwap: boolean
) =>
  Effect.gen(function* excluded() {
    if (byGrant || bySwap) {
      assert.equal(
        (yield* Effect.flip(writer.router.admit(request, open))).reason,
        "capacity"
      );
    }
    if (byGrant) {
      const failure = yield* Effect.flip(writer.swap);
      assert.ok(failure instanceof GrantBlocked);
      assert.equal(failure.reason, "grant_open");
    }
    if (bySwap) {
      assert.equal((yield* Effect.flip(writer.grant)).reason, "swap_open");
    }
  });

const leaveRows = (database: string) =>
  Effect.gen(function* previous() {
    const sql = yield* SqlClient.SqlClient;
    yield* createLeaseTable;
    yield* migrateGrantStore;
    for (const [index, [state, phase]] of cases.entries()) {
      const pool = `${database}-${index}`;
      const writer = yield* start(pool, "previous");
      if (state) {
        const result = yield* writer.grant;
        assert.equal(result.kind, "prepared");
        // Synthetic states include outcomes the unwired provider cannot produce.
        yield* sql`UPDATE watch_grant_attempts SET state=${state} WHERE pool=${pool}`;
      }
      if (phase) {
        const uncertain = phase === "uncertain";
        const prior = phase === "draining_claim";
        const journalPhase = prior ? "draining" : phase;
        yield* sql`INSERT INTO pool_account_audit
          (id,pool,generation,account,operation,phase,claim_digest,outcome,resolved_at)
          VALUES (${randomUUID()},${pool},1,${account},'refresh',
            ${uncertain ? "pending" : journalPhase},
            ${prior || phase === "claimed" ? "digest" : null},
            ${uncertain ? "uncertain" : null},
            CASE WHEN ${uncertain} THEN clock_timestamp() END)`;
      }
      yield* held(writer, state !== null, phase !== null);
    }
    process.send?.("committed");
    return yield* Effect.never;
  });

const replace = (database: string) =>
  Effect.gen(function* successor() {
    const sql = yield* SqlClient.SqlClient;
    for (const [index, [state, phase]] of cases.entries()) {
      const pool = `${database}-${index}`;
      const previous = { pool, generation: 1, owner: "previous" };
      const options = { accounts: [account], drainMs: 5000 };
      const grants = yield* wireGrants(previous, options);
      assert.ok(grants.drain);
      const old = yield* accountAudit(previous, {
        ...options,
        liveHolds,
        grantPhases: grants.phases,
      });
      yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp() WHERE pool=${pool}`;
      const writer = yield* start(pool, "replacement");
      assert.equal(writer.token.generation, 2);
      const stale = yield* Effect.flip(
        old.perform(account, "account.sign_in", Effect.succeed("applied"))
      );
      assert.ok(stale instanceof LeaseLost);
      const failure = yield* Effect.flip(
        drainGrantAttempt(
          previous,
          grants.drain,
          grantInput(randomUUID()),
          Date.now
        )
      );
      assert.equal(failure.reason, "lease");

      const byGrant =
        state !== null && state !== "draining" && state !== "prepared";
      const bySwap = phase !== null && phase !== "draining";
      yield* held(writer, byGrant, bySwap);
      // Simulate an operator's confirmed resolution. Neither release may
      // silently clear the other hold left by a previous writer.
      if (bySwap) {
        const rows =
          yield* sql`UPDATE pool_account_audit SET reconciled_at=clock_timestamp()
          WHERE pool=${pool} AND outcome='uncertain' RETURNING id`;
        assert.equal(rows.length, 1);
        yield* held(writer, byGrant, false);
      }
      if (byGrant) {
        const rows =
          yield* sql`UPDATE watch_grant_attempts SET state='reconciled', reconciliation='applied'
          WHERE pool=${pool} AND state=${state === "started" ? "uncertain" : state} RETURNING attempt_id`;
        assert.equal(rows.length, 1);
      }
      yield* writer.swap;
      const prepared = yield* writer.grant;
      assert.equal(prepared.kind, "prepared");
      yield* abandonGrantAttempt(writer.token, prepared.attempt, Date.now());
      const ticket = yield* writer.router.admit(request, open);
      yield* writer.router.finish(ticket, { kind: "never_dispatched" });
      console.log(
        "PASS takeover, stale writers refused, retry after release",
        state,
        phase
      );
    }
  });

const run = async () => {
  if (process.send) {
    const database = process.argv.at(2);
    assert.ok(database !== undefined);
    await Effect.runPromise(
      leaveRows(database).pipe(
        Effect.provide(connect("prior", { database, schema: "public" }))
      )
    );
    return;
  }
  const database = `recovery_${randomUUID().replaceAll("-", "")}`;
  await Effect.runPromise(
    Effect.gen(function* create() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE DATABASE ${sql(database)}`;
    }).pipe(Effect.provide(connect("server")))
  );
  const child = fork(import.meta.filename, [database]);
  const exited: Promise<unknown[]> = once(child, "exit");
  try {
    const [message]: unknown[] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(30_000) }),
      exited,
    ]);
    assert.equal(message, "committed");
  } finally {
    child.kill("SIGKILL");
    const [, signal] = await exited;
    assert.equal(signal, "SIGKILL");
  }
  await Effect.runPromise(
    replace(database).pipe(
      Effect.provide(connect("replacement", { database, schema: "public" }))
    )
  );
};
await run();
