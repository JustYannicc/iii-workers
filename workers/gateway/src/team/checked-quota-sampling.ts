import { isDeepStrictEqual } from "node:util";

import { Clock, Effect, Logger, References } from "effect";
import type { Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";
import { validUndatedLimits } from "pool-routing/claude-windows";
import { keepsBalances } from "watch/collector";

import type { Capability, Route } from "../proxy/client.ts";
import type { Router } from "../routing/router.ts";
import { guarded } from "../routing/store.ts";
import type { makeStore, State } from "../routing/store.ts";
import type { TeamConfig } from "./config.ts";
import { expectedOperatorQuota, expectedQuota } from "./quota-expectations.ts";
import { sampleQuota } from "./quota-sampling.ts";
import type { CheckedSource } from "./quota-sampling.ts";

type Config = Pick<TeamConfig, "pool" | "slots" | "maxAgeMs">;
type Policy = Pick<State, "generation" | "revision" | "exclusions">;
type Source = Pick<CheckedSource, "inventory" | "capabilities"> & {
  readonly config: Config;
  readonly router: Pick<Router, "quotaView">;
  readonly current: ReturnType<typeof makeStore>["current"];
  readonly operatorInventory?: true;
  readonly declaration: Effect.Effect<Schema.Json | undefined, unknown>;
};

const settings = ({ pool, slots, maxAgeMs }: Config) => ({
  pool,
  slots,
  maxAgeMs,
});
const policy = ({ generation, revision, exclusions }: Policy) => ({
  generation,
  revision,
  exclusions,
});

// Keep only the projection needed for this tick. The declaration never
// escapes this closure and a later mutation cannot extend its lifetime.
export const quotaCheck = (
  token: Generation,
  config: Config,
  declaration: Schema.Json | undefined,
  operatorInventory = false
) => {
  const project = operatorInventory ? expectedOperatorQuota : expectedQuota;
  const pinned = structuredClone(settings(config));
  const evidence = structuredClone(declaration);
  return (initial: Policy, started: number) => {
    if (pinned.pool !== token.pool || initial.generation !== token.generation) {
      return;
    }
    const original = structuredClone(policy(initial));
    const expected = project(
      { ...pinned, ...original, now: started },
      evidence
    );
    if (!expected) {
      return;
    }
    return {
      expected,
      valid: (latest: Policy, now: number) =>
        now >= started &&
        isDeepStrictEqual(pinned, settings(config)) &&
        isDeepStrictEqual(original, policy(latest)) &&
        project({ ...pinned, ...original, now }, evidence) !== undefined,
    };
  };
};

// A write may have pruned debits older than the routing horizon. Never
// accept a balance that could still need one, even if no write occurred.
// Watch discards balances on disconnected and unreadable slots.
const balanceCurrent = (
  route: Route,
  at: number,
  databaseTime: number,
  maxAgeMs: number,
  requireOpen = route.billing === "metered"
) => {
  const through = Math.max(at, databaseTime);
  const fresh = (observed: number) =>
    observed > 0 && observed <= at && through - observed <= maxAgeMs;
  return (
    validUndatedLimits(route) &&
    fresh(route.observedAt) &&
    route.windows.every(
      (window) =>
        fresh(window.observedAt) &&
        (!requireOpen || window.resetAt === null || window.resetAt > through)
    )
  );
};

// A passive subscription snapshot can still contain the previous cycle
// just after a reset. Do not carry that balance into the new cycle.
export const operatorBalanceCurrent = (
  route: Route,
  at: number,
  databaseTime: number,
  maxAgeMs: number
) => balanceCurrent(route, at, databaseTime, maxAgeMs, true);

export const balancesCurrent = (
  routes: readonly Route[],
  capabilities: readonly Capability[],
  at: number,
  databaseTime: number,
  maxAgeMs: number
) =>
  routes.every((route) => {
    const slot = capabilities.find(
      (row) => row.provider === route.provider && row.account === route.account
    );
    return (
      !slot ||
      !keepsBalances(slot.status) ||
      balanceCurrent(route, at, databaseTime, maxAgeMs)
    );
  });

const stale = Effect.fail("quota evidence unavailable" as const);
// Cap each statement from this point through transaction end, including
// capture and the last lease check. Never extend a shorter session limit.
const bounded = Effect.gen(function* boundStatements() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
  const [row] = yield* sql<{ millis: number }>`SELECT setting::integer AS millis
    FROM pg_catalog.pg_settings WHERE name='statement_timeout' AND unit='ms'`;
  if (!row || !Number.isSafeInteger(row.millis) || row.millis < 0) {
    return yield* stale;
  }
  if (row.millis === 0 || row.millis > 750) {
    yield* sql`SET LOCAL statement_timeout = '750ms'`;
  }
});

// A fixed setup diagnostic. The surrounding private SQL boundary suppresses
// driver errors, tracing and any logger supplied by the caller.
const missingPrivilege = Effect.logWarning(
  "Quota sampler cannot lock policy"
).pipe(
  Effect.provideService(References.CurrentLogAnnotations, {
    quotaPolicy: "permission_denied",
  }),
  Effect.provideService(References.CurrentLogSpans, []),
  Effect.provideService(
    References.CurrentLoggers,
    new Set([Logger.defaultLogger])
  )
);

// Provide a dedicated private SqlClient for this effect. The router and
// store.current must use that service and the same pool and generation.
export const sampleCheckedQuota = (
  generation: Generation,
  source: Source,
  cadence: "regular" | "extra",
  onPolicySignal?: (
    state: "quota_policy_permission_denied" | "quota_policy_authorized"
  ) => void
) =>
  Effect.gen(function* checkedTick() {
    const token = { ...generation };
    const sql = yield* SqlClient.SqlClient;
    const { config, current, declaration, inventory, capabilities, router } =
      source;
    let validAt: ((at: number) => boolean) | undefined;
    let databaseAt: number | undefined;
    let tick: ReturnType<ReturnType<typeof quotaCheck>>;
    const expected = Effect.gen(function* prepare() {
      const start = quotaCheck(
        token,
        config,
        yield* declaration,
        source.operatorInventory
      );
      const state = yield* sql.withTransaction(
        Effect.andThen(bounded, current)
      );
      tick = start(state, yield* Clock.currentTimeMillis);
      return tick?.expected;
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    let denied = false;
    let authorized = false;
    const checked: CheckedSource["checked"] = (routes, rows) =>
      guarded(
        Effect.gen(function* readView() {
          // setEnabled inserts the new revision in the same transaction as
          // its route update. Requests never write this table. Take SHARE
          // before reading state so even a disable + enable cannot slip by.
          yield* sql`LOCK TABLE gateway_policy_audit IN SHARE MODE`.pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                authorized = true;
              })
            ),
            Effect.tapError((error) =>
              Effect.sync(() => {
                denied = error.reason._tag === "AuthorizationError";
              })
            )
          );
          const view = yield* router.quotaView(routes);
          // Reject a shadow audit table. Sample the pruning clock after
          // reading state, since the Gateway clock can be slightly behind.
          const [tables] = yield* sql<{ ms: string }>`SELECT
            floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS ms
            FROM pg_catalog.pg_class a
            JOIN pg_catalog.pg_class r ON a.relnamespace = r.relnamespace
            WHERE a.oid = pg_catalog.to_regclass('gateway_policy_audit')
              AND r.oid = pg_catalog.to_regclass('gateway_route_state')
              AND a.relkind = 'r' AND r.relkind = 'r'`;
          const databaseTime = Number(tables?.ms);
          const checkedAt = yield* Clock.currentTimeMillis;
          const check = tick;
          if (
            !Number.isSafeInteger(databaseTime) ||
            view.pool !== token.pool ||
            view.maxAgeMs !== config.maxAgeMs ||
            !check ||
            !check.valid(view.policy, checkedAt)
          ) {
            return yield* stale;
          }
          databaseAt = databaseTime;
          validAt = (at) =>
            at >= checkedAt &&
            check.valid(view.policy, at) &&
            (source.operatorInventory === true ||
              balancesCurrent(
                view.enabled,
                rows,
                at,
                databaseTime,
                view.maxAgeMs
              ));
          return view;
        })
      );
    return yield* sampleQuota(
      token,
      {
        expected,
        requireCapabilityTimes: source.operatorInventory === true,
        ...(source.operatorInventory === true && {
          balanceCurrent: (route: Route, at: number) =>
            databaseAt !== undefined &&
            operatorBalanceCurrent(route, at, databaseAt, config.maxAgeMs),
        }),
        validAt: (at) => validAt?.(at) === true,
        inventory,
        capabilities,
        begin: guarded(bounded),
        checked,
      },
      cadence
    ).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          if (!denied && !authorized) {
            return Effect.void;
          }
          return Effect.sync(() => {
            try {
              onPolicySignal?.(
                denied
                  ? "quota_policy_permission_denied"
                  : "quota_policy_authorized"
              );
            } catch {
              // Status publication cannot change the sampling result.
            }
          }).pipe(Effect.andThen(denied ? missingPrivilege : Effect.void));
        })
      )
    );
  });
