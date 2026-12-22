// The managed runtime's routing as `recover` builds it, on PGlite: the real
// router, the vault journal and drain, routing's own `liveHolds`, and the
// grant wiring. Synthetic pool, account and grant names only.
import { randomUUID } from "node:crypto";

import { Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import type { Route } from "pool-routing";
import { migrateGrantStore } from "watch/grants";

import { accountAudit } from "../src/proxy/account-audit.ts";
import { liveHolds } from "../src/routing/drain.ts";
import { makeRouter } from "../src/routing/router.ts";
import { wireGrants } from "../src/team/grant-wiring.ts";
import { managedExclusions } from "../src/team/managed-recovery.ts";
import { postgres } from "./team-postgres.ts";

export const account = "slot-one";
const provider = "lab";

export const grantInput = (attemptId: string) => ({
  accountId: account,
  attemptId,
  audit: {
    accountId: account,
    blockedDemandAfter: 0,
    blockedDemandBefore: 1,
    decision: "redeem" as const,
    decisionId: `audit-${attemptId}`,
    expectedBlockedEvents: 0,
    grantId: `grant-${attemptId}`,
    provider: "synthetic-provider",
    reason: "capacity_gap",
    recordedAt: 0,
    redeemAt: 0,
  },
  before: { remainingGrantCount: 1, windows: [] },
  createdAt: 0,
  expected: { remainingGrantCount: 0, windows: [] },
  grantId: `grant-${attemptId}`,
  provider: "synthetic-provider",
});

/** `store`: the operator ran Watch's migration before this writer started. */
export const arrange = (
  store: boolean,
  prepare?: Effect.Effect<void, unknown, SqlClient.SqlClient>
) =>
  Effect.gen(function* setup() {
    const sql = yield* SqlClient.SqlClient;
    yield* createLeaseTable;
    const pool = randomUUID();
    const token = yield* acquire(pool, randomUUID(), 60_000);
    const now = Date.now() - 1000;
    yield* TestClock.setTime(now);
    if (store) {
      yield* migrateGrantStore;
    }
    if (prepare) {
      yield* prepare;
    }
    const route: Route = {
      account,
      provider,
      model: "version",
      aliases: [],
      billing: "quota",
      connected: true,
      healthy: true,
      maxStreams: 10,
      restriction: null,
      observedAt: now,
      windows: [
        {
          bucket: "calls",
          unit: "requests",
          kind: "quota",
          shared: false,
          limit: 100,
          remaining: 100,
          observedAt: now,
          resetAt: now + 60_000,
          periodMs: 60_000,
        },
      ],
    };
    const principal = {
      caller: randomUUID(),
      credential: randomUUID(),
      team: "team",
      admin: false,
      maxConcurrent: 10,
      expiresAt: now + 60_000,
      entitlements: [],
    };
    // In `recover`'s order: grants, journal, router, initialize, grant
    // recovery, routing recovery.
    const grants = yield* wireGrants(token, {
      accounts: [account],
      drainMs: 87_654,
    });
    const vaultDrain = {
      grantPhases: grants.phases,
      accounts: [account],
      liveHolds,
      drainMs: 5000,
    };
    const audit = yield* accountAudit(token, vaultDrain);
    const options = { pool, generation: token.generation };
    const grantExclusions = yield* managedExclusions(
      token,
      options,
      grants.feed
    );
    const key = Redacted.make(randomUUID());
    const router = makeRouter({
      ...(grants.admissionCheck && { admissionCheck: grants.admissionCheck }),
      grantExclusions,
      ...options,
      check: check(token),
      key,
      inventory: Effect.succeed([route]),
      maxQueue: 4,
      maxWaitMs: 1000,
      pinMs: 300_000,
      maxAgeMs: 60_000,
    });
    yield* router.initialize;
    yield* grants.recover;
    yield* router.recover;
    const admit = router.admit(
      {
        principal,
        verify: Effect.succeed(principal),
        model: route.model,
        estimate: { requests: 1 },
      },
      () => Effect.void
    );
    return {
      sql,
      key,
      route,
      pool,
      token,
      principal,
      grants,
      audit,
      vaultDrain,
      router,
      admit,
      journal: sql<{
        phase: string;
        outcome: string | null;
      }>`SELECT phase, outcome FROM pool_account_audit WHERE pool = ${pool}`,
      attempts: sql<{
        state: string;
      }>`SELECT state FROM watch_grant_attempts WHERE pool = ${pool}`,
      holds: router.snapshot.pipe(Effect.map((s) => s.streams.length)),
    };
  });

export const run = async <E>(
  program: Effect.Effect<void, E, SqlClient.SqlClient>
) => {
  await Effect.runPromise(
    program.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
};
