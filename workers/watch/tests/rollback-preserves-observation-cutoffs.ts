// Run with Node from a checkout containing the pinned release. Extract
// only its unmodified readers and writer, using the workspace dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, rmSync, symlinkSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { createLogger } from "evlog";
import { call, EvlogLogger, serve, testLayer } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";

import { capture, initialize, readings } from "../src/collector.ts";
import { forecast, gauges, status } from "../src/contracts.ts";
import { setup } from "../src/monitor.ts";
import { savePolicy } from "../src/policy.ts";
import { readGauges, readPageStatus, readProject } from "../src/queries.ts";
import { planningReadings } from "../src/stored-reading.ts";
import {
  at,
  directory,
  fire,
  healthFile,
  pool,
  timed,
} from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

// Advance to the last release before a format change. Keep the previous
// writer and both readers at that one commit and run this probe again.
const revision = "239b3045edef0a4289e92df619698b60c0424f62";
const previous = async () => {
  const cwd = path.resolve(import.meta.dirname, "../../..");
  const input = execFileSync(
    "git",
    [
      "archive",
      revision,
      "workers/watch/src",
      "workers/pools/src/restore/cutoff.ts",
    ],
    { cwd, maxBuffer: 8 * 1024 * 1024 }
  );
  execFileSync("tar", ["-xf", "-", "-C", directory], { input });
  symlinkSync(
    path.join(cwd, "workers/watch/node_modules"),
    path.join(directory, "node_modules"),
    "dir"
  );
  // Resolve only this probe's dynamic imports against the archived tree.
  // Relative imports inside those files then resolve there normally.
  const root = pathToFileURL(path.join(directory, "workers/watch/tests/"));
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      return context.parentURL === import.meta.url &&
        specifier.startsWith("../")
        ? next(new URL(specifier, root).href, context)
        : next(specifier, context);
    },
  });
  try {
    return {
      queries: await import("../src/queries.ts"),
      collector: await import("../src/collector.ts"),
      monitor: await import("../src/monitor.ts"),
      config: await import("../src/settings.ts"),
      capacity: await import("../src/capacity-forecast.ts"),
      gauge: await import("../src/gauges.ts"),
      page: await import("../src/status.ts"),
      cutoff: await import("../../pools/src/restore/cutoff.ts"),
    };
  } finally {
    hooks.deregister();
  }
};
type Previous = Awaited<ReturnType<typeof previous>>;

const write = (
  record: typeof capture,
  i: number,
  observedAt = at(i),
  slotAt = at(i)
) =>
  timed(
    at(i),
    record(
      [
        {
          provider: "codex",
          account: "one",
          model: "base",
          aliases: [],
          billing: "quota",
          connected: true,
          healthy: true,
          maxStreams: 1,
          restriction: null,
          observedAt: slotAt,
          windows: [
            {
              bucket: "primary",
              unit: "tokens",
              kind: "quota",
              shared: false,
              cadence: "fixed",
              remaining: 50,
              limit: 100,
              observedAt,
              periodMs: 604_800_000,
              resetAt: at(i) + 3_600_000,
            },
          ],
        },
      ],
      { streams: [], charges: [] },
      [{ provider: "codex", account: "one", status: "connected" }],
      "regular"
    )
  );

const policy = {
  zone: "UTC",
  weekStartsOn: 1,
  prices: [],
  annualLimit: null,
  otherMonthlyUsd: null,
};
const settings = { reserve: 0.2, failureRate: 0.05, retentionDays: 36 };

const rollback = (old: Previous) =>
  Effect.gen(function* probe() {
    const sql = yield* SqlClient.SqlClient;
    yield* createLeaseTable;
    const token = yield* acquire(pool, randomUUID(), 120_000);
    yield* initialize;
    yield* ledger;
    yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
    yield* sql`CREATE TABLE access_enrollment(team TEXT, at_ms BIGINT, enrolled INTEGER)`;
    yield* sql`INSERT INTO access_enrollment VALUES ('example',0,1)`;
    const config = { token, policy, healthFile, delivery: null };
    yield* setup(config);
    yield* savePolicy({ ...policy, ...settings });
    yield* write(capture, 0);
    const direct = yield* Effect.flip(
      timed(fire(0), old.queries.plan({ teamSizes: [] }))
    );
    assert.equal(direct._tag, "WatchUnavailable");
    const handlers = serve(
      old.capacity.forecastLive(old.queries.readProject),
      old.gauge.gaugesLive(
        old.queries.readGauges.pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.catchTag("PrivateSqlError", Effect.die)
        )
      ),
      old.page.statusLive(old.queries.readPageStatus())
    ).pipe(
      Layer.provideMerge(
        testLayer({ name: "watch", caller: { worker: "gateway" } })
      )
    );
    const failures = yield* timed(
      fire(0),
      Effect.gen(function* views() {
        const f = yield* Effect.flip(call(forecast, { teamSizes: [] }));
        const g = yield* Effect.flip(call(gauges, {}));
        const s = yield* Effect.flip(call(status, {}));
        assert.equal(g._tag, "GaugeFailure");
        return [f._tag, g._tag, g.reason, s._tag];
      }).pipe(Effect.provide(handlers))
    );
    console.log("Previous planner and views", direct._tag, failures);
    assert.deepEqual(failures, [
      "ForecastUnavailable",
      "GaugeFailure",
      "unavailable",
      "WatchUnavailable",
    ]);
    const tick = old.monitor
      .checkMinute(config)
      .pipe(
        Effect.provideService(EvlogLogger, createLogger()),
        Effect.provide(old.config.settings.of(settings))
      );
    for (const i of [0, 1]) {
      const error = yield* Effect.flip(timed(fire(i), tick));
      console.log("Previous monitor", error._tag, existsSync(healthFile));
      assert.equal(error._tag, "WatchUnavailable");
      assert.ok(!existsSync(healthFile));
    }
    yield* write(old.collector.capture, 1);
    yield* write(capture, 2);
    const versions =
      yield* sql`SELECT payload::jsonb->'v' AS v FROM watch_readings ORDER BY at_ms`;
    assert.deepEqual(versions, [{ v: 2 }, { v: null }, { v: 2 }]);
    const history = yield* planningReadings(at(0), at(2));
    assert.deepEqual(history, yield* readings(at(0), at(2)));
    assert.deepEqual(
      history.map((r) => r.at),
      [at(0), at(1), at(2)]
    );
    assert.equal(
      (yield* timed(fire(2), readProject({ teamSizes: [] }))).asOf,
      at(2)
    );
    assert.equal(
      (yield* timed(fire(2), readGauges)).providers[0]?.state,
      "learning"
    );
    assert.equal(
      (yield* timed(fire(2), readPageStatus())).history.at(-1)?.at,
      at(2)
    );
    console.log("Forward reads include v2, v1 and v2");
    // The refill is always later than the fence. Only an observation
    // after it may disqualify a capture. Check both kinds independently.
    yield* write(capture, 3, at(7));
    yield* write(capture, 4, at(4), at(7));
    yield* write(capture, 5, at(6));
    const bound = old.cutoff.bound("readings", "payload");
    assert.notEqual(bound, null);
    const result = yield* sql.unsafe(
      `SELECT (${bound}) > ${at(6)} AS later FROM watch_readings ORDER BY at_ms`
    );
    console.log("Previous cutoff detects future observations", result);
    assert.deepEqual(
      result,
      [false, false, false, true, true, false].map((later) => ({ later }))
    );
  });

try {
  const old = await previous();
  assert.notEqual(old.collector.capture, capture);
  const db = await startPostgres();
  try {
    await Effect.runPromise(
      rollback(old).pipe(Effect.provide(pgliteClient(db)))
    );
  } finally {
    await db.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
