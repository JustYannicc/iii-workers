import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";
import { drainGrantAttempt } from "watch/grants";

import { digest } from "../src/routing/store.ts";
import type { State } from "../src/routing/store.ts";
import { readAvailability } from "../src/team/availability-read.ts";
import {
  assessInventory,
  observationRoute,
  recordInventoryTime,
  withinObservationBudget,
} from "../src/team/availability-worker.ts";
import { idleProbe } from "../src/team/idle-probe.ts";
import { teamAvailability } from "../src/team/team-availability.ts";
import { WriterSignals } from "../src/team/writer-signals.ts";
import { route as claudeRoute, sonnet } from "./claude-routes.ts";
import { route } from "./team-dispatch-fixture.ts";
import { arrange, grantInput, run } from "./team-grant-fixture.ts";
import { configFor } from "./team-vault-fixture.ts";
import { collectSignals } from "./writer-signals.ts";

const empty: State = {
  keyId: "unused",
  revision: 0,
  generation: 1,
  active: [],
  settled: [],
  pins: [],
  exclusions: [],
  cooldowns: [],
};
const now = route.observedAt;
const config = configFor("fixture");
const cold = {
  ...route,
  connected: false,
  healthy: false,
  observedAt: 0,
  windows: [],
};
const exhausted = {
  ...route,
  windows: route.windows.map((w) => ({ ...w, remaining: 0 })),
};

test("only a current enabled team route supplies a candidate", () => {
  const assess = (rows: readonly (typeof route)[], state = empty) =>
    teamAvailability(config, rows, state, new Set(), now, { inventoryMs: 10 });
  assert.deepEqual(assess([route]), {
    reason: "candidate",
    until: now + 60_000,
  });
  assert.equal(assess([cold])?.reason, "no_reading");
  assert.equal(assess([exhausted])?.reason, "limits");
  assert.equal(
    assess([cold, { ...route, account: "two" }])?.reason,
    "candidate"
  );
  assert.equal(assess([{ ...route, observedAt: now - 61_000 }]), undefined);
  assert.equal(assess([route, route]), undefined);
  assert.equal(
    assess([route], { ...empty, exclusions: [route] })?.reason,
    "no_route"
  );
  assert.equal(
    assess([
      {
        ...route,
        restriction: {
          organization: "org",
          workspace: "group",
          project: "project",
          product: "test",
          group: "test",
          expiresAt: now + 1000,
        },
      },
    ])?.reason,
    "restricted"
  );
  assert.deepEqual(
    assess([route], {
      ...empty,
      cooldowns: [{ ...route, retryAt: now + 100 }],
    }),
    { reason: "blocked", until: now + 100 }
  );
});

test("a fresh candidate and its expiry are independent of inventory order", () => {
  const other = {
    ...route,
    account: "two",
    windows: route.windows.map((w) => ({
      ...w,
      bucket: "other",
      resetAt: now + 1000,
    })),
  };
  const stale = { ...other, observedAt: now - 61_000 };
  const limited = {
    ...other,
    windows: other.windows.map((w) => ({ ...w, remaining: 0 })),
  };
  const assess = (rows: readonly (typeof route)[]) =>
    teamAvailability(config, rows, empty, new Set(), now, { inventoryMs: 10 });
  for (const peer of [other, stale, limited]) {
    for (const rows of [
      [route, peer],
      [peer, route],
    ]) {
      assert.deepEqual(assess(rows), {
        reason: "candidate",
        until: now + 60_000,
      });
    }
  }
  for (const rows of [
    [stale, exhausted],
    [exhausted, stale],
  ]) {
    assert.equal(assess(rows), undefined);
  }
  assert.deepEqual(assess([cold, limited]), assess([limited, cold]));
});

test("a Claude model that can use the other family's remaining balance still counts", () => {
  const claude = {
    ...route,
    provider: "claude",
    model: "claude-sonnet-4-6",
    windows: ["five_hour", "seven_day", "seven_day_opus"].map((name) => ({
      bucket: `one-${name}`,
      unit: "basis_points" as const,
      kind: "quota" as const,
      cadence: "fixed" as const,
      shared: false,
      limit: 10_000,
      remaining: name === "seven_day_opus" ? 0 : 5000,
      observedAt: now,
      resetAt: now + 50_000,
      periodMs: name === "five_hour" ? 18_000_000 : 604_800_000,
    })),
  };
  assert.equal(
    teamAvailability(
      { ...config, hasPauseCounter: true },
      [claude],
      empty,
      new Set(),
      now
    )?.reason,
    "candidate"
  );
  assert.equal(
    teamAvailability(
      { ...config, hasPauseCounter: false },
      [claude],
      empty,
      new Set(),
      now
    )?.reason,
    "blocked"
  );
  assert.equal(
    teamAvailability(
      config,
      [{ ...claude, model: "claude-opus-4-6" }],
      empty,
      new Set(),
      now
    )?.reason,
    "limits"
  );
});

test.each([true, false])(
  "read-only snapshot checks the lease, journal and grant store (%s)",
  async (store) => {
    await run(
      Effect.gen(function* inspect() {
        const {
          pool,
          token,
          key,
          route: slot,
          grants,
          sql,
          holds,
        } = yield* arrange(store);
        const input = {
          ...config,
          pool,
          hasPauseCounter: false,
          keyId: `grants:v1:${digest({ pool, key }, "key")}`,
        };
        const observe = () =>
          TestClock.setTime(Date.now()).pipe(
            Effect.andThen(readAvailability(input, token, store, [slot], 10))
          );
        assert.equal((yield* observe()).reason, "candidate");
        assert.equal(yield* holds, 0);
        yield* sql`ALTER TABLE gateway_route_state RENAME TO original_routes`;
        yield* sql`CREATE VIEW gateway_route_state AS SELECT DISTINCT pool,body FROM original_routes`;
        assert.equal(yield* Effect.isFailure(observe()), true);
        yield* sql`DROP VIEW gateway_route_state`;
        yield* sql`CREATE TABLE gateway_route_state AS SELECT * FROM original_routes UNION ALL SELECT * FROM original_routes`;
        assert.equal(yield* Effect.isFailure(observe()), true);
        yield* sql`DROP TABLE gateway_route_state`;
        yield* sql`ALTER TABLE original_routes RENAME TO gateway_route_state`;
        yield* sql`ALTER TABLE pool_leases RENAME TO original_leases`;
        yield* sql`CREATE TABLE pool_leases AS SELECT * FROM original_leases`;
        yield* sql`INSERT INTO pool_leases(pool,owner,generation,expires_at)
          SELECT pool,owner,generation+1,expires_at FROM original_leases`;
        assert.equal(yield* Effect.isFailure(observe()), true);
        yield* sql`DROP TABLE pool_leases`;
        yield* sql`ALTER TABLE original_leases RENAME TO pool_leases`;
        yield* sql`ALTER TABLE pool_account_audit RENAME TO original_journal`;
        yield* sql`CREATE VIEW pool_account_audit AS SELECT * FROM original_journal WHERE false`;
        assert.equal(yield* Effect.isFailure(observe()), true);
        yield* sql`DROP VIEW pool_account_audit`;
        yield* sql`ALTER TABLE original_journal RENAME TO pool_account_audit`;
        assert.equal((yield* observe()).reason, "candidate");
        if (grants.drain) {
          yield* sql`ALTER TABLE watch_grant_feed RENAME TO original_feed`;
          yield* sql`CREATE TABLE watch_grant_feed AS SELECT * FROM original_feed`;
          yield* sql`INSERT INTO watch_grant_feed SELECT pool,generation+1 FROM original_feed`;
          assert.equal(yield* Effect.isFailure(observe()), true);
          yield* sql`UPDATE watch_grant_feed SET generation=${token.generation}`;
          assert.equal(yield* Effect.isFailure(observe()), true);
          yield* sql`DROP TABLE watch_grant_feed`;
          yield* sql`ALTER TABLE original_feed RENAME TO watch_grant_feed`;
          const attempt = yield* drainGrantAttempt(
            token,
            grants.drain,
            grantInput("proof"),
            Date.now
          );
          assert.equal(attempt.kind, "prepared");
        } else {
          yield* sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation,phase)
        VALUES(gen_random_uuid(),${pool},${token.generation},${slot.account},'refresh','draining')`;
        }
        assert.equal((yield* observe()).reason, "blocked");
        if (store) {
          yield* sql`UPDATE watch_grant_attempts SET pool=NULL, generation=NULL`;
          assert.equal(yield* Effect.isFailure(observe()), true);
          yield* sql`UPDATE watch_grant_attempts SET state='abandoned'`;
          assert.equal((yield* observe()).reason, "candidate");
        }
        yield* sql`INSERT INTO pool_account_audit(id,pool,generation,account,operation,phase)
        VALUES(gen_random_uuid(),${pool},${token.generation},repeat('a',129),'refresh','draining')`;
        assert.equal(yield* Effect.isFailure(observe()), true);
        yield* sql`UPDATE pool_account_audit SET phase='abandoned',outcome='abandoned',resolved_at=clock_timestamp() WHERE octet_length(account)>128`;
        yield* sql`UPDATE pool_leases SET expires_at=clock_timestamp()`;
        assert.equal(yield* Effect.isFailure(observe()), true);
      })
    );
  }
);

test("a timed out assessment cannot hold the scheduler or fault the writer", async () => {
  await Effect.runPromise(
    Effect.gen(function* observe() {
      const { events, signals, faults } = collectSignals();
      let published = 0;
      let calls = 0;
      const runtime = {
        isStopped: () => false,
        fresh: () => true,
        run: <A, E, R>(work: Effect.Effect<A, E, R>) => work,
      };
      const probe = yield* Effect.forkChild(
        idleProbe(
          runtime,
          {
            read: Effect.succeed([route]),
            assess: () => {
              calls += 1;
              return calls === 1
                ? Effect.never
                : Effect.succeed({
                    reason: "candidate" as const,
                    until: 60_000,
                  });
            },
          },
          () => false,
          { healthy: true },
          new Set()
        ).pipe(
          Effect.provideService(WriterSignals, {
            ...signals,
            beginAvailability: () => () => {
              published += 1;
            },
          })
        ),
        { startImmediately: true }
      );
      yield* TestClock.adjust(1001);
      assert.deepEqual(events, ["scheduled_inventory_available"]);
      assert.equal(published, 0);
      yield* TestClock.setTime(35_001);
      assert.equal(published, 1);
      assert.deepEqual(faults, []);
      yield* Fiber.interrupt(probe);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("a result still waiting on thread teardown is discarded and the thread is stopped", async () => {
  const entry = new URL(
    `data:text/javascript,${encodeURIComponent(`
    import { parentPort } from "node:worker_threads";
    parentPort.once("message", () => {
      parentPort.postMessage({ reason: "candidate", until: Date.now() + 60_000 });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    });
  `)}`
  );
  const token = { pool: config.pool, owner: config.owner, generation: 1 };
  const routes = [route];
  recordInventoryTime(routes, 10, undefined);
  const start = performance.now();
  const failed = await Effect.runPromise(
    Effect.isFailure(assessInventory(entry, config, token, false)(routes))
  );
  assert.equal(failed, true);
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 800 && elapsed < 1500, String(elapsed));
});

test("observation limits reject oversized input before structured cloning", () => {
  assert.ok(withinObservationBudget([route]));
  assert.ok(!withinObservationBudget(Array.from({ length: 513 }, () => route)));
  assert.ok(
    !withinObservationBudget([
      { ...route, aliases: Array.from({ length: 4097 }, () => "a") },
    ])
  );
  assert.ok(
    !withinObservationBudget([{ ...route, model: "a".repeat(256 * 1024) }])
  );
});

test("a unique alias cannot bypass an ambiguous canonical spelling", () => {
  const other = { ...route, model: "other", aliases: [route.model] };
  const sample = teamAvailability(
    config,
    [{ ...route, aliases: ["unique"] }, other],
    {
      ...empty,
      exclusions: [other],
    },
    new Set(),
    now
  );
  assert.equal(sample?.reason, "no_route");
});

test("the observer keeps a confirmed plan without a session limit usable", () => {
  const full = claudeRoute(sonnet, "one", []);
  const at = full.observedAt;
  const row = {
    ...full,
    noSession: true as const,
    windows: full.windows.slice(1, 2),
  };
  const assess = (r: typeof full) =>
    teamAvailability(config, [observationRoute(r)], empty, new Set(), at, {
      inventoryMs: 10,
    })?.reason;
  assert.equal(assess(row), "candidate");
  assert.notEqual(assess({ ...full, windows: row.windows }), "candidate");
});

test("the observer keeps a proven seat without a common week usable", () => {
  const full = claudeRoute(sonnet, "one", []);
  const windows = full.windows.filter((w) => !w.bucket.endsWith("-seven_day"));
  const assess = (r: typeof full) =>
    teamAvailability(
      config,
      [observationRoute(r)],
      empty,
      new Set(),
      full.observedAt,
      { inventoryMs: 10 }
    )?.reason;
  assert.equal(assess({ ...full, noWeek: true, windows }), "candidate");
  assert.notEqual(assess({ ...full, windows }), "candidate");
});

test("the observer copies only known properties at every depth", () => {
  const extra = "extra".repeat(100_000);
  const value = {
    ...route,
    extra,
    windows: route.windows.map((w) => ({ ...w, extra })),
    restriction: {
      organization: "o",
      workspace: "w",
      project: "p",
      group: "g",
      product: "t",
      expiresAt: now + 1,
      extra,
    },
  };
  assert.ok(withinObservationBudget([value]));
  assert.ok(!JSON.stringify(observationRoute(value)).includes("extra"));
});
