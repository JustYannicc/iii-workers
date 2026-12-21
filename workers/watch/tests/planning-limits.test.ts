import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { createLogger } from "evlog";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize as initializeLedger } from "ledger/ingest";
import { afterAll, onTestFinished, test } from "vitest";

import { aliases, initializeHistory } from "../src/aliases.ts";
import { capture, captureUnavailable, readings } from "../src/collector.ts";
import { monitorPlan } from "../src/monitor-plan.ts";
import type { MonitorRead } from "../src/monitor-plan.ts";
import { setup } from "../src/monitor.ts";
import { pageStatus } from "../src/page-status.ts";
import { PlanTimeout } from "../src/planning-inputs.ts";
import { plan, readGauges, readPageStatus } from "../src/queries.ts";
import { replayPosition } from "../src/reading-order.ts";
import { planningReadings, PlanTooLarge } from "../src/stored-reading.ts";
import {
  at,
  captureMinute,
  directory,
  fire,
  healthFile,
  pool,
  provider,
  task,
  tick,
  timed,
} from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
  rmSync(directory, { recursive: true, force: true });
});

const fixture = async () => {
  const db = await template.clone();
  onTestFinished(async () => {
    await db.close();
  });
  const run = async <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(pgliteClient(db))));
  const token = await run(
    Effect.gen(function* tables() {
      yield* createLeaseTable;
      yield* initializeHistory;
      return yield* acquire(pool, randomUUID(), 120_000);
    })
  );
  const monitor = { ...task(token), inventory: undefined };
  await run(setup(monitor));
  return { run, monitor };
};

test("page boundaries preserve extra captures, exact values and verified tie order", async () => {
  const { run } = await fixture();
  await run(
    Effect.gen(function* compare() {
      const sql = yield* SqlClient.SqlClient;
      const names = yield* aliases;
      const rows = Array.from({ length: 257 }, (_, i) => {
        const instant = at(0) + i;
        const routes = [0, 1].map((id) => ({
          provider,
          account: names.account(provider, String(id)),
          model: "test",
          billing: "quota",
          connected: true,
          healthy: true,
          observedAt: instant,
          streams: id,
          maxStreams: 2,
          windows: [
            {
              bucket: names.bucket(provider, String(id)),
              kind: "quota",
              unit: "tokens",
              limit: 500,
              remaining: 500 - i,
              observedAt: instant,
              periodMs: 60_000,
              resetAt: at(1),
              reserved: id,
              shared: false,
            },
          ],
        }));
        const payload = JSON.stringify({
          at: instant,
          routes,
          regular: i % 5 === 0,
        });
        return {
          instant,
          payload,
          proof: names.order.seal(instant, payload, [1, 0]),
        };
      });
      yield* sql`INSERT INTO watch_readings(at_ms,payload,proof)
      SELECT (row->>'instant')::bigint,row->>'payload',row->>'proof'
      FROM jsonb_array_elements(${JSON.stringify(rows)}::jsonb) AS row`;
      const result = yield* planningReadings(at(0), at(1));
      assert.equal(result.length, 257);
      assert.deepEqual(result, yield* readings(at(0), at(1)));
      for (const row of result) {
        assert.deepEqual(row.routes.map(replayPosition), [1, 0]);
      }
      yield* sql`UPDATE watch_readings SET proof='bad' WHERE at_ms=${at(0) + 256}`;
      const failed = yield* Effect.flip(planningReadings(at(0), at(1)));
      assert.equal(failed._tag, "WatchUnavailable");
      yield* sql`UPDATE watch_readings SET payload=repeat('x',131072) WHERE at_ms=${at(0) + 256}`;
      assert.ok(
        (yield* Effect.flip(planningReadings(at(0), at(1)))) instanceof
          PlanTooLarge
      );
    })
  );
});

test("an unknown capture version refuses both the planning and the light read", async () => {
  const { run, monitor } = await fixture();
  const log = createLogger();
  await run(
    Effect.gen(function* unsupported() {
      const names = yield* aliases;
      const sql = yield* SqlClient.SqlClient;
      const atMs = at(0);
      const payload = JSON.stringify({
        v: 3,
        at: atMs,
        regular: true,
        routes: [],
      });
      const proof = names.order.seal(atMs, payload, []);
      yield* sql`INSERT INTO watch_readings(at_ms,payload,proof) VALUES (${atMs},${payload},${proof})`;
      const failure = yield* Effect.flip(planningReadings(atMs, atMs));
      assert.ok(
        failure instanceof Error && failure.message === "invalid_watch_capture"
      );
      yield* Effect.flip(tick(monitor, fire(0), log));
      assert.equal(log.getContext().planningFailure, "invalid_watch_capture");
    })
  );
});

test("the heartbeat precedes planning, repeated refusals hold alarms and the next tick retries", async () => {
  const { run, monitor } = await fixture();
  const config = { ...monitor, policy: { ...monitor.policy, annualLimit: 1 } };
  const alarms = Effect.gen(function* inspect() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{
      kind: string;
      healthy_samples: number;
    }>`SELECT kind,healthy_samples FROM watch_incidents
      WHERE kind IN ('reserve','budget') AND state='open' ORDER BY kind`;
  });
  let calls = 0;
  const readPlan: MonitorRead = (limit) =>
    Effect.gen(function* read() {
      const i = calls;
      calls += 1;
      assert.equal(limit, 1);
      const file = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ checkedAt: Schema.Int }))
      )(readFileSync(healthFile, "utf-8"));
      assert.equal(file.checkedAt, fire(i));
      if (i === 2) {
        return yield* new PlanTooLarge();
      }
      if (i === 3 || i === 4) {
        return yield* new PlanTimeout();
      }
      const breach = i < 2;
      return {
        overBudget: breach,
        breaches: new Set(breach ? [provider] : []),
        projection: {
          asOf: at(i),
          enrolled: 1,
          stages: [
            {
              annualUsd: breach ? 2 : 1,
              headcount: 1,
              incrementalMonthlyUsd: 0,
              monthEndUsd: 1,
              providers: [
                {
                  provider,
                  quality: "ready" as const,
                  paid: 1,
                  healthy: 1,
                  additional: 0,
                  baseline: null,
                  bindingAt: null,
                  demand: null,
                  monthlyUsd: 0,
                  peakGap: null,
                  reason: null,
                  required: 1,
                  weeklyGap: null,
                },
              ],
            },
          ],
        },
      };
    });
  await run(
    Effect.gen(function* observe() {
      for (const i of [0, 1, 2, 3, 4, 5]) {
        const log = createLogger();
        yield* captureMinute(monitor.token, i);
        yield* tick({ ...config, readPlan }, fire(i), log);
        const failure = i === 2 ? "size_limit" : "timeout";
        const held = i >= 2 && i <= 4;
        const watch = { providers: 1, planningAvailable: !held };
        assert.deepEqual(
          log.getContext(),
          held ? { watch, planningFailure: failure } : { watch }
        );
        if (i >= 1) {
          assert.deepEqual(
            yield* alarms,
            ["budget", "reserve"].map((kind) => ({
              kind,
              healthy_samples: i === 5 ? 1 : 0,
            }))
          );
        }
      }
    })
  );
  assert.equal(calls, 6);
});

test("a queued forecast cannot credit a newer regular capture to the previous tick", async () => {
  const { run, monitor } = await fixture();
  await run(
    Effect.gen(function* delayed() {
      const sql = yield* SqlClient.SqlClient;
      yield* initializeLedger;
      yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
      yield* sql`CREATE TABLE access_enrollment(team TEXT, at_ms BIGINT, enrolled INTEGER)`;
      yield* sql`INSERT INTO access_enrollment VALUES ('example', 0, 4)`;
      yield* captureMinute(monitor.token, 0);
      yield* tick(monitor, fire(0));
      const first = { through: fire(0), capture: at(0) };
      const before = yield* plan({ teamSizes: [] }, "scheduled", first);
      yield* timed(at(0) + 10_000, captureUnavailable(monitor.token, "extra"));
      assert.deepEqual(
        yield* plan({ teamSizes: [] }, "scheduled", first),
        before
      );
      assert.equal(
        (yield* timed(fire(0), plan({ teamSizes: [] }))).projection.asOf,
        at(0) + 10_000
      );
      yield* captureMinute(monitor.token, 1);
      const read = (cutoff: typeof first) =>
        plan({ teamSizes: [] }, "scheduled", cutoff);
      assert.equal((yield* read(first)).projection.asOf, at(0));
      const late = yield* Effect.flip(read({ ...first, through: fire(1) }));
      assert.equal(late._tag, "WatchUnavailable");
      assert.equal(
        (yield* read({ through: fire(1), capture: at(1) })).projection.asOf,
        at(1)
      );
    })
  );
});

test("a cancelled PostgreSQL statement exposes only the fixed timeout reason", async () => {
  const { run } = await fixture();
  await run(
    Effect.gen(function* timeout() {
      const sql = yield* SqlClient.SqlClient;
      yield* initializeLedger;
      yield* sql`CREATE FUNCTION interrupted() RETURNS text AS $$
      BEGIN RAISE EXCEPTION 'planted-private-field' USING ERRCODE = '57014'; END;
      $$ LANGUAGE plpgsql`;
      yield* sql`CREATE VIEW access_enrollment AS SELECT interrupted() AS team, 0::bigint AS at_ms, 1 AS enrolled`;
      const failure = yield* Effect.flip(
        monitorPlan(null, { through: fire(0), capture: null })
      );
      assert.ok(failure instanceof PlanTimeout);
      assert.doesNotMatch(JSON.stringify(failure), /planted-private-field/u);
    })
  );
});

const measuredSlot = {
  provider: "claude",
  account: "slot",
  status: "connected",
};
const modelRoute = (model: string) => ({
  account: measuredSlot.account,
  provider: measuredSlot.provider,
  model,
  aliases: [],
  billing: "quota" as const,
  connected: true,
  healthy: true,
  maxStreams: 1,
  restriction: null,
  observedAt: at(0),
  windows: [
    {
      bucket: "slot-seven_day_opus",
      kind: "quota" as const,
      cadence: "fixed" as const,
      unit: "tokens" as const,
      shared: false,
      limit: 100,
      remaining: 80,
      observedAt: at(0),
      periodMs: 604_800_000,
      resetAt: at(4),
    },
  ],
});

const write = (models: string[]) =>
  timed(
    at(0),
    capture(
      models.map(modelRoute),
      { charges: [], streams: [] },
      [measuredSlot],
      "regular"
    )
  );

test("the collector refuses oversized model lists and labels without writing a partial minute", async () => {
  const { run } = await fixture();
  const models = Array.from({ length: 8 }, (_, i) => String(i));
  await run(
    Effect.gen(function* limits() {
      yield* Effect.flip(write([...models, "extra"]));
      yield* Effect.flip(write(["é".repeat(65)]));
      assert.deepEqual(yield* readings(at(0), at(0)), []);
      yield* write(models);
      const [sample] = yield* planningReadings(at(0), at(0));
      assert.deepEqual(
        sample?.routes.map((row) => row.model),
        models
      );
      assert.equal(
        sample?.routes[0]?.windows[0]?.claudeWindow,
        "seven_day_opus"
      );
      assert.notEqual(
        sample?.routes[0]?.windows[0]?.bucket,
        "slot-seven_day_opus"
      );
    })
  );
});

test("gauge and status read shared windows from either model across differing route health", async () => {
  const { run, monitor } = await fixture();
  await run(
    Effect.gen(function* readMixedHealth() {
      const sql = yield* SqlClient.SqlClient;
      yield* initializeLedger;
      yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
      yield* sql`CREATE TABLE access_enrollment(team TEXT, at_ms BIGINT, enrolled INTEGER)`;
      yield* sql`INSERT INTO access_enrollment VALUES ('example', 0, 4)`;
      for (const i of [0, 1]) {
        const routes = [
          modelRoute("a"),
          { ...modelRoute("b"), healthy: false },
        ];
        if (i === 1) {
          routes.reverse();
        }
        yield* timed(
          at(i),
          capture(
            [...routes, { ...modelRoute("c"), account: "other", windows: [] }],
            { charges: [], streams: [] },
            [
              measuredSlot,
              { ...measuredSlot, account: "other", status: "unavailable" },
            ],
            "regular"
          )
        );
        yield* tick(monitor, fire(i));
        const view = yield* timed(fire(i), readGauges);
        assert.deepEqual(view.providers, [
          {
            provider: "claude",
            state: "unavailable",
            observedAt: at(i),
            accounts: { measured: 1, unknown: 1 },
          },
        ]);
        const status = pageStatus(yield* timed(fire(i), readPageStatus()));
        assert.deepEqual(
          status.providers.map((p) => [p.healthy, p.paid]),
          [[1, 2]]
        );
      }
    })
  );
});

test("a measured pool needs a positive enrollment before either capacity read can return figures", async () => {
  const { run, monitor } = await fixture();
  await run(
    Effect.gen(function* newPool() {
      const sql = yield* SqlClient.SqlClient;
      yield* initializeLedger;
      yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, NULL::bigint AS cutoff`;
      yield* sql`CREATE TABLE access_enrollment(team TEXT, at_ms BIGINT, enrolled INTEGER)`;
      yield* captureMinute(monitor.token, 0);
      const forecast = timed(fire(0), plan({ teamSizes: [8] }));
      const gauges = timed(fire(0), readGauges);
      assert.ok(yield* Effect.isFailure(forecast));
      yield* tick(monitor, fire(0));
      for (const enrollment of ["unobserved", "empty"] as const) {
        const projection = {
          asOf: null,
          enrolled: null,
          stages: [],
          enrollment,
        };
        assert.deepEqual((yield* forecast).projection, projection);
        assert.deepEqual(yield* gauges, { enrollment, providers: [] });
        const scheduled = yield* monitorPlan(1, {
          through: fire(0),
          capture: at(0),
        });
        assert.deepEqual(scheduled, {
          projection,
          breaches: [],
          overBudget: false,
        });
        if (enrollment === "unobserved") {
          yield* sql`INSERT INTO access_enrollment VALUES ('example', 0, 0)`;
        }
      }
      yield* sql`UPDATE access_enrollment SET enrolled=1`;
      assert.equal((yield* forecast).projection.enrolled, 1);
      assert.equal((yield* gauges).providers.length, 1);
      yield* sql`CREATE OR REPLACE VIEW access_enrollment_status AS SELECT false AS verified, NULL::bigint AS cutoff`;
      assert.equal((yield* forecast).projection.enrollment, "unverified");
      assert.deepEqual(yield* gauges, {
        enrollment: "unverified",
        providers: [],
      });
      yield* sql`DROP VIEW access_enrollment_status`;
      assert.ok(yield* Effect.isFailure(forecast));
      assert.ok(yield* Effect.isFailure(gauges));
      yield* sql`CREATE VIEW access_enrollment_status AS SELECT true AS verified, 0::bigint AS cutoff`;
      assert.equal((yield* forecast).projection.learningSince, 0);
      yield* sql`DROP TABLE access_enrollment`;
      assert.ok(yield* Effect.isFailure(forecast));
      assert.ok(yield* Effect.isFailure(gauges));
    })
  );
});
