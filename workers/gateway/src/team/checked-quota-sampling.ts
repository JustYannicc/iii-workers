import { isDeepStrictEqual } from "node:util";

import { Clock, Effect } from "effect";
import type { Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";

import { guarded } from "../routing/store.ts";
import type { makeStore, State } from "../routing/store.ts";
import type { TeamConfig } from "./config.ts";
import { expectedQuota } from "./quota-expectations.ts";
import { sampleQuota } from "./quota-sampling.ts";

type Config = Pick<TeamConfig, "pool" | "slots" | "maxAgeMs">;
type Policy = Pick<State, "generation" | "revision" | "exclusions">;
type Source = Omit<
  Parameters<typeof sampleQuota>[1],
  "expected" | "validAt"
> & {
  readonly config: Config;
  readonly current: ReturnType<typeof makeStore>["current"];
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
  declaration: Schema.Json | undefined
) => {
  const pinned = structuredClone(settings(config));
  const evidence = structuredClone(declaration);
  return (initial: Policy, started: number) => {
    if (pinned.pool !== token.pool || initial.generation !== token.generation) {
      return;
    }
    const original = structuredClone(policy(initial));
    const expected = expectedQuota(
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
        expectedQuota({ ...pinned, ...original, now }, evidence) !== undefined,
    };
  };
};

const stale = Effect.fail("quota evidence unavailable" as const);
// Cap each statement from this point through transaction end, including
// capture and the last lease check. Never extend a shorter session limit.
const bounded = Effect.gen(function* boundStatements() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ millis: number }>`SELECT setting::integer AS millis
    FROM pg_catalog.pg_settings WHERE name='statement_timeout' AND unit='ms'`;
  if (!row || !Number.isSafeInteger(row.millis) || row.millis < 0) {
    return yield* stale;
  }
  if (row.millis === 0 || row.millis > 750) {
    yield* sql`SET LOCAL statement_timeout = '750ms'`;
  }
});

// Supply the router and store.current for the same pool, lease and private
// client. Only database reads belong in current and the router snapshot.
export const sampleCheckedQuota = (
  generation: Generation,
  source: Source,
  cadence: "regular" | "extra"
) =>
  Effect.gen(function* checkedTick() {
    const token = { ...generation };
    const sql = yield* SqlClient.SqlClient;
    const { config, current, declaration, inventory, capabilities, router } =
      source;
    let validAt: ((at: number) => boolean) | undefined;
    let tick: ReturnType<ReturnType<typeof quotaCheck>>;
    const expected = Effect.gen(function* prepare() {
      const start = quotaCheck(token, config, yield* declaration);
      const state = yield* sql.withTransaction(
        Effect.andThen(bounded, current)
      );
      tick = start(state, yield* Clock.currentTimeMillis);
      return tick?.expected;
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    const snapshot = Effect.gen(function* readSnapshot() {
      const result = yield* router.snapshot;
      const state = policy(yield* current);
      // Repeatable read alone can still see the old revision. Locking a
      // concurrently changed row fails instead, even after disable + enable.
      // Do not wait behind an active writer or issue a second observation.
      const held = yield* sql`SELECT 1 FROM gateway_route_state
        WHERE pool=${token.pool} FOR SHARE NOWAIT`;
      const checkedAt = yield* Clock.currentTimeMillis;
      const check = tick;
      if (held.length !== 1 || !check || !check.valid(state, checkedAt)) {
        return yield* stale;
      }
      validAt = (at) => at >= checkedAt && check.valid(state, at);
      return result;
    });
    return yield* sampleQuota(
      token,
      {
        expected,
        validAt: (at) => validAt?.(at) === true,
        inventory,
        capabilities,
        router: {
          verifyInventory: (routes) =>
            guarded(Effect.andThen(bounded, router.verifyInventory(routes))),
          enabled: (routes) => router.enabled(routes),
          snapshot: guarded(snapshot),
        },
      },
      cadence
    );
  });
