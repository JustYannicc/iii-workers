// Multi-session checks for postgres-sampling.ts. A single connection cannot
// distinguish taking a lock from reacquiring one it already owns.
import assert from "node:assert/strict";

import { Clock, Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { readings } from "watch/collector";

import type { RouterOptions } from "../src/routing/router.ts";
import { makeRouter } from "../src/routing/router.ts";
import { makeStore } from "../src/routing/store.ts";
import { sampleCheckedQuota } from "../src/team/checked-quota-sampling.ts";

const slot = {
  provider: "codex",
  account: "one",
  service: false,
  inactive: false,
};
const model = "small";

export const proveOverlap = (token: Generation, options: RouterOptions) =>
  Effect.gen(function* concurrent() {
    const sql = yield* SqlClient.SqlClient;
    const clock = yield* TestClock.make();
    const at = Date.now();
    const router = makeRouter(options);
    const { current } = makeStore(options);
    const routes = [
      {
        ...slot,
        model,
        aliases: [],
        billing: "quota" as const,
        connected: true,
        healthy: true,
        maxStreams: 2,
        restriction: null,
        observedAt: at,
        windows: ["quota-primary", "quota-secondary"].map((bucket) => ({
          bucket,
          shared: false,
          unit: "basis_points" as const,
          kind: "quota" as const,
          limit: 100,
          remaining: 80,
          observedAt: at,
          resetAt: at + 60_000,
          periodMs: 60_000,
        })),
      },
    ];
    const sample = (
      offset: number,
      afterRead = Effect.void,
      onPolicy?: Parameters<typeof sampleCheckedQuota>[3]
    ) =>
      Effect.gen(function* observe() {
        const now = at + offset;
        yield* clock.setTime(now);
        yield* sampleCheckedQuota(
          token,
          {
            config: { pool: token.pool, slots: [slot], maxAgeMs: 60_000 },
            current,
            router: {
              quotaView: (input) =>
                router.quotaView(input).pipe(Effect.tap(() => afterRead)),
            },
            declaration: Effect.succeed({
              pool: token.pool,
              generation: token.generation,
              revision: 0,
              observedAt: at,
              validUntil: at + 60_000,
              accounts: [
                {
                  ...slot,
                  bucket: "quota",
                  shared: false,
                  models: [{ model, restricted: false }],
                },
              ],
            }),
            inventory: Effect.succeed(routes),
            capabilities: Effect.succeed([
              { ...slot, method: "loopback", status: "connected" },
            ]),
          },
          "regular",
          onPolicy
        ).pipe(Effect.provideService(Clock.Clock, clock));
        const rows = yield* readings(now, now);
        assert.equal(rows.length, 1);
        assert.equal(rows[0]?.routes.length, 1);
      });
    const locked = yield* Deferred.make<undefined>();
    const release = yield* Deferred.make<undefined>();
    const writer = yield* Effect.forkChild(
      sql.withTransaction(
        Effect.gen(function* write() {
          yield* check(token);
          yield* sql`SELECT 1 FROM gateway_route_state WHERE pool=${token.pool} FOR UPDATE`;
          yield* Deferred.succeed(locked, undefined);
          yield* Deferred.await(release);
        })
      )
    );
    yield* Deferred.await(locked);
    yield* sample(0).pipe(
      Effect.ensuring(Deferred.succeed(release, undefined))
    );
    yield* Fiber.join(writer);

    const read = yield* Deferred.make<undefined>();
    const resume = yield* Deferred.make<undefined>();
    const reader = yield* Effect.forkChild(
      sample(
        1,
        Effect.andThen(
          Deferred.succeed(read, undefined),
          Deferred.await(resume)
        )
      )
    );
    yield* Deferred.await(read);
    // The writer can still commit a reservation update. A policy insert
    // would need ROW EXCLUSIVE on the audit table and must wait instead.
    yield* sql`UPDATE gateway_route_state SET body=body WHERE pool=${token.pool}`;
    const failure = yield* sql
      .withTransaction(
        sql`LOCK TABLE gateway_policy_audit IN ROW EXCLUSIVE MODE NOWAIT`
      )
      .pipe(Effect.flip);
    assert.equal(failure.reason._tag, "LockTimeoutError");
    yield* Deferred.succeed(resume, undefined);
    yield* Fiber.join(reader);

    // Repeat the same fixture with an observer that throws after the
    // policy lock. Neither the committed payload nor the return can change.
    const bytes = sql`SELECT payload FROM watch_readings WHERE at_ms=${at + 2}`;
    yield* sample(2);
    const original = yield* bytes;
    assert.equal(original.length, 1);
    yield* sql`DELETE FROM watch_readings WHERE at_ms=${at + 2}`;
    const notices: string[] = [];
    yield* sample(2, Effect.void, (code) => {
      notices.push(code);
      throw new Error("observer failed");
    });
    assert.deepEqual(notices, ["quota_policy_authorized"]);
    assert.deepEqual(yield* bytes, original);
  }).pipe(Effect.timeout("10 seconds"));
