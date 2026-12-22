import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";

import { Deferred, Effect, Fiber, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { createLogger } from "evlog";
import { EvlogLogger } from "iii-effect";
import {
  acquire,
  createLeaseTable,
  release,
} from "iii-effect-adapters/generation";
import { initialize as ledger } from "ledger/ingest";
import { afterAll, onTestFinished, test } from "vitest";

import { initializeHistory } from "../src/aliases.ts";
import { capture, readings } from "../src/collector.ts";
import { openIncidents } from "../src/incidents.ts";
import { checkMinute, setup } from "../src/monitor.ts";
import { inactiveSampling } from "../src/sampling-mode.ts";
import {
  at,
  captureMinute,
  directory,
  fire,
  healthFile,
  pool,
  services,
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
  const client = pgliteClient(db);
  const run = async <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(client)));
  const token = await run(
    Effect.gen(function* prepare() {
      yield* createLeaseTable;
      yield* initializeHistory;
      yield* ledger;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA pool_watch`;
      yield* sql`CREATE TABLE pool_watch.pool_sampling_mode (
      pool text, owner text, generation bigint, mode text, since_ms bigint)`;
      const current = yield* acquire(pool, randomUUID(), 120_000);
      yield* setup(task(current));
      return current;
    })
  );
  const mode = (name: string) =>
    SqlClient.SqlClient.use(
      (sql) =>
        sql`INSERT INTO pool_watch.pool_sampling_mode VALUES
    (${pool},${token.owner},${token.generation},${name},floor(extract(epoch FROM clock_timestamp())*1000))`
    );
  const config = {
    ...task(token),
    inventory: undefined,
    readPlan: () =>
      Effect.succeed({
        projection: { asOf: null, enrolled: null, stages: [] },
        breaches: new Set<string>(),
        overBudget: false,
      }),
  };
  return { run, token, mode, config };
};

const decodeHealth = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      checkedAt: Schema.Int,
      healthy: Schema.Boolean,
      deliveryFailed: Schema.Boolean,
      mode: Schema.optionalKey(Schema.String),
      sampling: Schema.optionalKey(Schema.String),
    })
  )
);
const health = () => decodeHealth(readFileSync(healthFile, "utf-8"));

for (const name of ["off", "snapshot_only"]) {
  test(`a live ${name} writer skips quota alarms without making a reading`, async () => {
    const { run, mode, config } = await fixture();
    await run(
      Effect.gen(function* verify() {
        yield* mode(name);
        yield* tick(
          { ...config, readPlan: () => assert.fail("quota planning ran") },
          fire(0)
        );
        assert.deepEqual(health(), {
          checkedAt: fire(0),
          healthy: true,
          deliveryFailed: false,
          sampling: "not_configured",
          mode: name,
        });
        assert.deepEqual(yield* openIncidents, []);
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(yield* sql`SELECT * FROM watch_readings`, []);
      })
    );
  });
}

test("an expired writer's snapshot-only mode cannot excuse a new generation's missed tick", async () => {
  const { run, mode, config, token } = await fixture();
  await run(
    Effect.gen(function* replace() {
      yield* mode("snapshot_only");
      yield* release(token);
      const next = yield* acquire(pool, randomUUID(), 120_000);
      yield* tick({ ...config, token: next }, fire(1));
      assert.equal(health().healthy, false);
      assert.deepEqual(
        (yield* openIncidents).map((i) => i.kind),
        ["heartbeat"]
      );
    })
  );
});

test("a confirmed expected capture still publishes healthy capacity", async () => {
  const { run, mode, config, token } = await fixture();
  await run(
    Effect.gen(function* verify() {
      yield* mode("expected");
      yield* captureMinute(token, 0);
      yield* tick(config, fire(0));
      assert.deepEqual(health(), {
        checkedAt: fire(0),
        healthy: true,
        deliveryFailed: false,
      });
    })
  );
});

test("a deliberate disconnect counts as a capture until the regular reading expires", async () => {
  const { run, mode, config } = await fixture();
  const slot = { account: "slot", provider: "codex", observedAt: at(0) };
  await run(
    Effect.gen(function* disconnected() {
      yield* mode("expected");
      yield* timed(
        at(0),
        capture(
          [
            {
              ...slot,
              model: "model",
              aliases: [],
              maxStreams: 1,
              restriction: null,
              billing: "quota",
              connected: false,
              healthy: false,
              windows: [],
            },
          ],
          { charges: [], streams: [] },
          [
            {
              ...slot,
              status: "unavailable",
              hold: { kind: "admin_disconnected" },
            },
          ],
          "regular"
        )
      );
      const [minute] = yield* readings(at(0), at(0));
      assert.equal(minute?.regular, true);
      assert.equal(minute?.routes[0]?.hold?.kind, "admin_disconnected");
      assert.deepEqual(minute?.routes[0]?.windows, []);
      yield* tick(config, fire(0));
      assert.deepEqual(health(), {
        checkedAt: fire(0),
        healthy: true,
        deliveryFailed: false,
      });
      assert.deepEqual(yield* openIncidents, []);
      yield* tick(config, at(0) + 120_000);
      assert.equal(health().healthy, false);
      assert.deepEqual(
        (yield* openIncidents).map((i) => i.kind),
        ["heartbeat"]
      );
    })
  );
});

for (const name of [
  "missing",
  "expected",
  "unexpected",
  "wrong_owner",
  "contradictory",
  "old",
  "missing_view",
]) {
  test(`${name} mode evidence cannot silence the missing-capture alarm`, async () => {
    const { run, mode, config } = await fixture();
    await run(
      Effect.gen(function* verify() {
        const sql = yield* SqlClient.SqlClient;
        if (name !== "missing") {
          const normal = name === "expected" ? name : "off";
          yield* mode(name === "unexpected" ? "unrecognized" : normal);
        }
        if (name === "wrong_owner") {
          yield* sql`UPDATE pool_watch.pool_sampling_mode SET owner='different'`;
        }
        if (name === "old") {
          yield* sql`UPDATE pool_watch.pool_sampling_mode SET generation=0`;
        }
        if (name === "contradictory") {
          yield* mode("expected");
        }
        if (name === "missing_view") {
          yield* sql`DROP TABLE pool_watch.pool_sampling_mode`;
        }
        yield* tick(config, fire(1));
        assert.equal(health().healthy, false);
        assert.equal(health().sampling, undefined);
        assert.deepEqual(
          (yield* openIncidents).map((i) => i.kind),
          ["heartbeat"]
        );
      })
    );
  });
}

test("off preserves an open incident and gives no recovery credit", async () => {
  const { run, mode, config } = await fixture();
  await run(
    Effect.gen(function* verify() {
      yield* tick(config, fire(0));
      const opened = yield* openIncidents;
      assert.equal(opened.length, 1);
      yield* mode("off");
      for (const i of [1, 2, 3]) {
        yield* tick(config, fire(i));
      }
      assert.deepEqual(yield* openIncidents, opened);
      assert.equal(health().sampling, "not_configured");
    })
  );
});

test("a dead writer cannot excuse a missing capture before takeover", async () => {
  const { run, mode, token } = await fixture();
  await run(
    Effect.gen(function* verify() {
      yield* mode("off");
      assert.equal(yield* inactiveSampling(token), "off");
      yield* release(token);
      assert.equal(yield* inactiveSampling(token), undefined);
    })
  );
});

test("a regular capture contradicts an off declaration", async () => {
  const { run, mode, config, token } = await fixture();
  await run(
    Effect.gen(function* verify() {
      yield* mode("off");
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE pool_watch.pool_sampling_mode SET since_ms=1`;
      yield* captureMinute(token, 0);
      yield* tick(config, fire(3));
      assert.equal(health().healthy, false);
      assert.equal(health().sampling, undefined);
      assert.ok((yield* openIncidents).some((i) => i.kind === "heartbeat"));
    })
  );
});

test("a delivery failure remains visible when sampling is off", async () => {
  const { run, mode, config } = await fixture();
  await run(
    Effect.gen(function* verify() {
      yield* tick(config, fire(0));
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE watch_outbox SET failed_at=1`;
      yield* mode("off");
      yield* tick(config, fire(1));
      assert.equal(health().sampling, "not_configured");
      assert.equal(health().deliveryFailed, true);
    })
  );
});

const target = {
  channel: "C01234567",
  functionId: "slack::chat::post-message" as const,
  owner: "Operations",
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/check",
  providers: ["example"],
};

test("a later inactive tick reaches the sender while the first plan is held", async () => {
  const { run, mode, config } = await fixture();
  const started = Deferred.makeUnsafe<undefined>();
  const finish = Deferred.makeUnsafe<undefined>();
  const observed: unknown[] = [];
  const check = checkMinute({
    ...config,
    delivery: target,
    observe(sample) {
      observed.push(sample);
    },
    readPlan: () =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(finish)),
        Effect.andThen(config.readPlan())
      ),
  }).pipe(
    Effect.provideService(EvlogLogger, createLogger()),
    Effect.provide(services)
  );
  await run(
    Effect.gen(function* overlap() {
      const first = yield* Effect.forkChild(timed(fire(0), check));
      yield* Deferred.await(started);
      yield* mode("snapshot_only");
      yield* timed(fire(1), check);
      assert.deepEqual(observed.at(-1), {
        checkedAt: fire(1),
        healthy: true,
        mode: "snapshot_only",
      });
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(first);
      assert.deepEqual(yield* openIncidents, []);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`SELECT kind FROM watch_outbox WHERE kind <> 'digest'`,
        []
      );
    })
  );
});

test("an inactive monitor still queues the previous week's digest once", async () => {
  const { run, mode, config } = await fixture();
  await run(
    Effect.gen(function* inactiveDigest() {
      const monitor = { ...config, delivery: target };
      yield* setup(monitor);
      yield* mode("off");
      const monday = Date.UTC(2026, 11, 21, 9);
      yield* tick(monitor, monday);
      yield* tick(monitor, monday + 60_000);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(yield* sql`SELECT kind FROM watch_outbox`, [
        { kind: "digest" },
      ]);
    })
  );
});
