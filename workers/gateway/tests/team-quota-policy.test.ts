import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Clock, Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { initializeAdminAudit } from "events/admin";
import { CurrentInvocation } from "iii-effect";
import {
  acquire,
  check,
  createLeaseTable,
} from "iii-effect-adapters/generation";
import { test, vi } from "vitest";
import { initialize, readings } from "watch/collector";

import { makeRouter } from "../src/routing/router.ts";
import { makeStore } from "../src/routing/store.ts";
import { sampleCheckedQuota } from "../src/team/checked-quota-sampling.ts";
import { route } from "./team-dispatch-fixture.ts";
import { postgres } from "./team-postgres.ts";

const slot = {
  account: "one",
  provider: "codex",
  inactive: false,
  service: false,
};
const setup = Effect.gen(function* prepare() {
  const sql = yield* SqlClient.SqlClient;
  yield* createLeaseTable;
  const token = yield* acquire("example", randomUUID(), 60_000);
  const at = Date.now();
  const model = "first";
  const inventory = [
    {
      ...route,
      ...slot,
      model,
      observedAt: at,
      windows: ["quota-primary", "quota-secondary"].map((bucket) => ({
        bucket,
        kind: "quota" as const,
        unit: "basis_points" as const,
        limit: 100,
        remaining: 100,
        observedAt: at,
        resetAt: at + 60_000,
        periodMs: 60_000,
        shared: false,
      })),
    },
  ];
  const options = {
    ...token,
    check: check(token),
    key: Redacted.make(randomUUID()),
    inventory: Effect.succeed(inventory),
    maxQueue: 2,
    maxWaitMs: 1000,
    pinMs: 1000,
    maxAgeMs: 60_000,
  };
  const router = makeRouter(options);
  const { current } = makeStore(options);
  yield* router.initialize;
  yield* initializeAdminAudit;
  const admin = {
    caller: "operator",
    credential: "session",
    team: "team",
    admin: true,
    maxConcurrent: 1,
    expiresAt: at + 60_000,
    entitlements: [],
  };
  const change = (enabled: boolean, revision: number) =>
    router.setEnabled(Effect.succeed(admin), {
      provider: slot.provider,
      model,
      enabled,
      revision,
    });
  return { at, change, current, model, options, router, sql, token };
});

test("each effective policy write inserts its revision before changing route state in the same transaction", async () => {
  await Effect.runPromise(
    Effect.gen(function* run() {
      const { change, current, sql } = yield* setup;
      // A revision without an audit insert would bypass the sampler's lock.
      yield* sql`CREATE FUNCTION require_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.body::jsonb->'exclusions' IS DISTINCT FROM NEW.body::jsonb->'exclusions'
          AND NOT EXISTS (SELECT FROM gateway_policy_audit
            WHERE pool=NEW.pool AND revision=(NEW.body::jsonb->>'revision')::bigint
              AND xmin::text = pg_current_xact_id()::text) THEN
          RAISE EXCEPTION 'missing policy change';
        END IF;
        RETURN NEW;
      END $$`;
      yield* sql`CREATE TRIGGER verify_change BEFORE UPDATE ON gateway_route_state
      FOR EACH ROW EXECUTE FUNCTION require_audit()`;
      assert.equal(yield* change(false, 0), 1);
      assert.equal((yield* current).exclusions.length, 1);
      assert.equal(yield* change(false, 1), 1);
      assert.equal(yield* change(true, 1), 2);
      assert.deepEqual((yield* current).exclusions, []);
      assert.deepEqual(
        yield* sql`SELECT revision::int, enabled FROM gateway_policy_audit ORDER BY revision`,
        [
          { revision: 1, enabled: false },
          { revision: 2, enabled: true },
        ]
      );
    }).pipe(Effect.provide(postgres))
  );
});

test("checked captures withhold stale or incomplete reads and roll back on lease loss", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "quota-"));
  try {
    const file = path.join(folder, "alias");
    await writeFile(file, randomBytes(32), { mode: 0o600 });
    vi.stubEnv("POOL_NAME", "example");
    vi.stubEnv("POOL_WATCH_ALIAS_FILE", file);
    await Effect.runPromise(
      Effect.gen(function* run() {
        const { at, change, current, model, options, router, token } =
          yield* setup;
        yield* initialize;
        const clock = yield* TestClock.make();
        const { inventory } = options;
        const observe = (
          offset: number,
          revision: number,
          edit: Effect.Effect<void, unknown, SqlClient.SqlClient> = Effect.void,
          overrides: Partial<Parameters<typeof sampleCheckedQuota>[1]> = {}
        ) =>
          Effect.gen(function* observeOnce() {
            const now = at + offset;
            yield* clock.setTime(now);
            const sql = yield* SqlClient.SqlClient;
            yield* sampleCheckedQuota(
              token,
              {
                config: { pool: token.pool, slots: [slot], maxAgeMs: 60_000 },
                current,
                router,
                inventory,
                capabilities: Effect.as(edit, [
                  {
                    ...slot,
                    status: "connected" as const,
                    method: "loopback" as const,
                  },
                ]).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
                declaration: Effect.succeed({
                  pool: token.pool,
                  generation: token.generation,
                  revision,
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
                ...overrides,
              },
              "regular"
            ).pipe(Effect.provideService(Clock.Clock, clock));
            const rows = yield* readings(now, now);
            assert.equal(rows.length, 1);
            return rows[0];
          });
        assert.equal((yield* observe(0, 0))?.routes.length, 1);
        const edit = change(false, 0).pipe(
          Effect.andThen(change(true, 1)),
          Effect.asVoid
        );
        assert.equal((yield* observe(1, 0, edit))?.unavailable, true);
        assert.equal((yield* observe(2, 2))?.routes.length, 1);
        const stale = inventory.pipe(
          Effect.map((routes) =>
            routes.map((r) => ({
              ...r,
              windows: r.windows.map((w) => ({
                ...w,
                observedAt: at - 60_000,
              })),
            }))
          )
        );
        for (const [index, overrides] of [
          { inventory: stale },
          { capabilities: Effect.succeed([]) },
          { inventory: Effect.fail("read failed") },
          { capabilities: Effect.fail("read failed") },
          { router: makeRouter({ ...options, maxAgeMs: 30_000 }) },
        ].entries()) {
          const missing = yield* observe(3 + index, 2, Effect.void, overrides);
          assert.deepEqual(missing, {
            at: at + 3 + index,
            regular: true,
            unavailable: true,
            routes: [],
          });
        }
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE FUNCTION lose_lease() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN UPDATE pool_leases SET generation=generation+1; RETURN NEW; END $$`;
        yield* sql`CREATE TRIGGER lose_after_write AFTER INSERT ON watch_readings
          FOR EACH ROW EXECUTE FUNCTION lose_lease()`;
        const failed = yield* Effect.flip(observe(9, 2));
        assert.equal(failed._tag, "CaptureUnconfirmed");
        assert.deepEqual(yield* readings(at + 9, at + 9), []);
        yield* check(token);
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  } finally {
    vi.unstubAllEnvs();
    await rm(folder, { recursive: true, force: true });
  }
});

test("invalid invocation, pool, transaction or generation stops before reading any evidence", async () => {
  vi.stubEnv("POOL_NAME", "example");
  try {
    await Effect.runPromise(
      Effect.gen(function* guard() {
        const { current, router, token, sql, options } = yield* setup;
        let reads = 0;
        const sample = (generation = token) =>
          sampleCheckedQuota(
            generation,
            {
              config: { pool: token.pool, slots: [slot], maxAgeMs: 60_000 },
              current,
              router,
              inventory: options.inventory,
              capabilities: Effect.succeed([]),
              declaration: Effect.sync(() => {
                reads += 1;
                return {};
              }),
            },
            "regular"
          );
        for (const probe of [
          sample().pipe(
            Effect.provideService(CurrentInvocation, {
              functionId: "test",
              invocationId: "test",
              caller: undefined,
              within: undefined,
            })
          ),
          sql.withTransaction(sample()),
          sample({ ...token, generation: token.generation + 1 }),
        ]) {
          assert.equal((yield* Effect.flip(probe))._tag, "CaptureUnconfirmed");
        }
        vi.stubEnv("POOL_NAME", "different");
        assert.equal((yield* Effect.flip(sample()))._tag, "CaptureUnconfirmed");
        assert.equal(reads, 0);
      }).pipe(Effect.provide(postgres))
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
