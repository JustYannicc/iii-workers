import { randomUUID } from "node:crypto";

import { Deferred, Effect, Layer, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  acquire,
  check,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import type { Route } from "pool-routing";

import { accountAudit, journalExclusions } from "../src/proxy/account-audit.ts";
import type { LiveHolds } from "../src/proxy/account-drain.ts";
import { liveHolds as countHolds } from "../src/routing/drain.ts";
import { makeRouter } from "../src/routing/router.ts";
import { postgres } from "./team-postgres.ts";

const slot = { account: "one", provider: "lab" };
export const { account } = slot;

export const arrange = Effect.fnUntraced(function* setup(
  multipleProviders: boolean
) {
  yield* createLeaseTable;
  const pool = randomUUID();
  const owner = () => acquire(pool, randomUUID(), 60_000);
  const token = yield* owner();
  const now = Date.now() - 1000;
  yield* TestClock.setTime(now);
  const route: Route = {
    ...slot,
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
  const exclusions = journalExclusions({ pool });
  const poll = yield* Deferred.make<undefined>();
  let calls = 0;
  const liveHolds: LiveHolds = (lease, target) =>
    countHolds(lease, target).pipe(
      Effect.tap(() =>
        Effect.suspend(() => {
          calls += 1;
          return calls === 2 ? Deferred.succeed(poll, undefined) : Effect.void;
        })
      )
    );
  const drain = { accounts: [account], liveHolds, drainMs: 200 };
  const audit = yield* accountAudit(token, drain);
  // Every owner of the pool shares the route key, as a restarted gateway does.
  const key = Redacted.make(randomUUID());
  const routerFor = (owned: typeof token) =>
    makeRouter({
      pool,
      generation: owned.generation,
      check: check(owned),
      grantExclusions: exclusions,
      key,
      inventory: Effect.succeed(
        multipleProviders
          ? [route, { ...route, provider: "other", model: "second" }]
          : [route]
      ),
      maxQueue: 2,
      maxWaitMs: 1000,
      pinMs: 300_000,
      maxAgeMs: 60_000,
    });
  const router = routerFor(token);
  yield* router.initialize;
  yield* router.recover;
  // A later owner of the same pool, with route state of its own generation.
  // The caller releases the earlier lease first.
  const nextOwner = Effect.gen(function* nextOwner() {
    const next = yield* owner();
    const nextRouter = routerFor(next);
    yield* nextRouter.initialize;
    yield* nextRouter.recover;
    return next;
  });
  const admitModel = (model: string) =>
    router.admit(
      {
        principal,
        verify: Effect.succeed(principal),
        model,
        estimate: { requests: 1 },
      },
      () => Effect.void
    );
  const takeover = Effect.gen(function* takeover() {
    yield* release(token);
    const next = yield* owner();
    return yield* accountAudit(next, drain);
  });
  const sql = yield* SqlClient.SqlClient;
  const rows = sql`SELECT phase,outcome FROM pool_account_audit WHERE pool=${pool}`;
  return {
    principal,
    admit: admitModel(route.model),
    other: admitModel("second"),
    token,
    router,
    audit,
    rows,
    // A direct observation needs the same row lock as router admission.
    exclusions: sql.withTransaction(
      countHolds(token, account).pipe(Effect.andThen(exclusions))
    ),
    takeover,
    nextOwner,
    pool,
    poll,
    drain,
    calls: () => calls,
  };
});

export const run = async <E>(
  program: Effect.Effect<void, E, SqlClient.SqlClient>
) => {
  await Effect.runPromise(
    program.pipe(Effect.provide(Layer.merge(postgres, TestClock.layer())))
  );
};
