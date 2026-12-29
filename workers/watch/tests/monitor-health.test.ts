import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";

import { Deferred, Effect, Fiber, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { createLogger } from "evlog";
import { defineFunction, EvlogLogger } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { RunInput, RunOutput } from "iii-effect-adapters/schedule";
import { fire as deliver } from "iii-effect-adapters/testing/schedule";
import { initialize as initializeLedger } from "ledger/ingest";
import { afterAll, onTestFinished, test } from "vitest";

import type { HealthSample } from "../src/alarms.ts";
import { initializeHistory } from "../src/aliases.ts";
import type { MonitorRead } from "../src/monitor-plan.ts";
import {
  checkMinute,
  monitor as scheduledMonitor,
  setup,
} from "../src/monitor.ts";
import type { Monitor } from "../src/monitor.ts";
import type { Target } from "../src/notice.ts";
import { PlanTimeout } from "../src/planning-inputs.ts";
import { planningPressure } from "../src/planning-pressure.ts";
import { readSlot } from "../src/read-slot.ts";
import {
  at,
  captureMinute,
  clock,
  directory,
  fire,
  healthFile,
  pool,
  provider,
  services,
  task,
  timed,
} from "./support/monitor-history.ts";
import { pgliteClient, startPostgres } from "./support/pglite.ts";

const template = await startPostgres();
afterAll(async () => {
  await template.close();
  rmSync(directory, { recursive: true, force: true });
});

const target: Target = {
  channel: "C01234567",
  functionId: "slack::chat::post-message",
  owner: "Operations",
  signInUrl: "https://example.org/sign-in",
  runbookUrl: "https://example.org/check",
  providers: [provider],
};
const ready = Effect.succeed({
  projection: { asOf: null, enrolled: null, stages: [] },
  breaches: new Set<string>(),
  overBudget: false,
});

const decodeFlags = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      healthy: Schema.Boolean,
      checkedAt: Schema.Int,
      deliveryFailed: Schema.Boolean,
      planningWarning: Schema.optionalKey(Schema.String),
    })
  )
);

const fixture = async (
  delivery: Target | null,
  readPlan: MonitorRead,
  inventory?: Monitor["inventory"]
) => {
  const db = await template.clone();
  onTestFinished(async () => {
    await db.close();
  });
  const run = async <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(pgliteClient(db))));
  let sample: HealthSample | undefined;
  const config = await run(
    Effect.gen(function* prepare() {
      yield* createLeaseTable;
      yield* initializeHistory;
      yield* initializeLedger;
      const token = yield* acquire(pool, randomUUID(), 120_000);
      const monitor = {
        ...task(token),
        planning: planningPressure(),
        inventory,
        delivery,
        readPlan,
        observe: (reading: HealthSample) => {
          sample = reading;
        },
      };
      yield* setup(monitor);
      return monitor;
    })
  );
  const minute = checkMinute(config).pipe(
    Effect.provideService(EvlogLogger, createLogger()),
    Effect.provide(services)
  );
  const check = (i: number) =>
    captureMinute(config.token, i).pipe(Effect.andThen(timed(fire(i), minute)));
  const assertSample = (i: number, healthy: boolean) => {
    const expected = { checkedAt: fire(i), healthy };
    if (delivery) {
      assert.deepEqual(sample, expected);
    } else {
      assert.deepEqual(JSON.parse(readFileSync(healthFile, "utf-8")), {
        ...expected,
        deliveryFailed: false,
      });
    }
  };
  const reported = (): HealthSample => {
    if (delivery) {
      assert.ok(sample);
      return sample;
    }
    return decodeFlags(readFileSync(healthFile, "utf-8"));
  };
  return { run, check, assertSample, config, reported };
};

for (const delivery of [null, target]) {
  const mode = delivery ? "with delivery" : "without delivery";
  test(`two consecutive planning failures hold health until a full tick ${mode}`, async () => {
    let failed = true;
    const { run, check, assertSample } = await fixture(delivery, () =>
      failed ? Effect.fail(new PlanTimeout()) : ready
    );
    await run(
      Effect.gen(function* repeated() {
        for (const i of [0, 1, 2, 3, 4]) {
          failed = i !== 3;
          yield* check(i);
          assertSample(i, i !== 1 && i !== 2);
        }
      })
    );
  });

  test(`failed incident writes cannot keep reporting healthy ${mode}`, async () => {
    const { run, check, assertSample } = await fixture(delivery, () => ready);
    await run(
      Effect.gen(function* rejectWrites() {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`ALTER TABLE watch_evaluation_clock ADD CONSTRAINT no_capture CHECK (provider <> '/capture')`;
        for (const i of [0, 1]) {
          yield* Effect.flip(check(i));
          assertSample(i, i === 0);
        }
        yield* sql`ALTER TABLE watch_evaluation_clock DROP CONSTRAINT no_capture`;
        yield* check(2);
        assertSample(2, true);
      })
    );
  });
}

test("a 20 second administrator read never delays the sender's capacity sample", async () => {
  const slot = readSlot();
  const queued = Effect.runSync(Deferred.make<undefined>());
  let started = false;
  const { run, check, assertSample } = await fixture(target, (_, cutoff) =>
    Deferred.succeed(queued, undefined).pipe(
      Effect.andThen(
        slot.monitor(
          Effect.suspend(() => {
            started = true;
            assert.deepEqual(cutoff, { through: fire(0), capture: at(0) });
            return ready;
          })
        )
      )
    )
  );
  await run(
    Effect.gen(function* contend() {
      const page = yield* Effect.forkChild(
        timed(fire(0), slot.page(Effect.sleep(20_000), "busy")),
        { startImmediately: true }
      );
      const tick = yield* Effect.forkChild(check(0));
      yield* Deferred.await(queued);
      assertSample(0, true);
      yield* clock.setTime(fire(0) + 19_999);
      assert.equal(started, false);
      yield* clock.setTime(fire(0) + 20_000);
      yield* Fiber.join(page);
      yield* Fiber.join(tick);
      assert.equal(started, true);
      assertSample(0, true);
    })
  );
});

for (const delivery of [target, null]) {
  test(`overlapping minutes refresh health but never replay plans ${delivery ? "with delivery" : "without delivery"}`, async () => {
    const started = Deferred.makeUnsafe<undefined>();
    const release = Deferred.makeUnsafe<undefined>();
    const captures: (number | null)[] = [];
    const { run, config, assertSample } = await fixture(delivery, (_, cutoff) =>
      Effect.gen(function* holdPlan() {
        captures.push(cutoff.capture);
        yield* Deferred.succeed(started, undefined);
        yield* Deferred.await(release);
        return yield* ready;
      })
    );
    const job = {
      spec: defineFunction({
        id: "watch::sample",
        description: "Fire the monitor through its registered observer.",
        input: RunInput,
        output: RunOutput,
      }),
    };
    const sample = (i: number) => deliver(job, new Date(fire(i)));
    const scheduled = scheduledMonitor({
      ...config,
      startedAt: at(0),
    }).pipe(Layer.provideMerge(services));
    await run(
      timed(
        fire(0),
        Effect.gen(function* overrun() {
          yield* captureMinute(config.token, 0);
          yield* clock.setTime(fire(0));
          const first = yield* Effect.forkChild(sample(0));
          yield* Deferred.await(started);
          yield* captureMinute(config.token, 1);
          yield* clock.setTime(fire(1));
          assert.ok((yield* sample(1)).ran);
          assertSample(1, true);
          yield* captureMinute(config.token, 2);
          yield* clock.setTime(fire(2));
          assert.ok((yield* sample(2)).ran);
          assertSample(2, false);
          yield* Deferred.succeed(release, undefined);
          assert.ok((yield* Fiber.join(first)).ran);
          assertSample(2, false);
          yield* captureMinute(config.token, 3);
          yield* clock.setTime(fire(3));
          assert.ok((yield* sample(3)).ran);
          assertSample(3, true);
          assert.deepEqual(captures, [at(0), at(3)]);
        }).pipe(Effect.provide(scheduled))
      )
    );
  });
}

test("a check held before sampling cannot evaluate the overlapping minute", async () => {
  const started = Deferred.makeUnsafe<undefined>();
  const release = Deferred.makeUnsafe<undefined>();
  let first = true;
  const inventory = Effect.gen(function* delay() {
    if (first) {
      first = false;
      yield* Deferred.succeed(started, undefined);
      yield* Deferred.await(release);
    }
    return new Map();
  });
  const captures: (number | null)[] = [];
  const { run, check, assertSample } = await fixture(
    target,
    (_, cutoff) => {
      captures.push(cutoff.capture);
      return ready;
    },
    inventory
  );
  await run(
    Effect.gen(function* contend() {
      const held = yield* Effect.forkChild(check(0));
      yield* Deferred.await(started);
      yield* check(1);
      assertSample(1, true);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(held);
      assertSample(1, true);
      assert.deepEqual(captures, [at(0)]);
      const sql = yield* SqlClient.SqlClient;
      const rows =
        yield* sql`SELECT at_ms::float8 AS at FROM watch_evaluation_clock WHERE provider='/capture'`;
      assert.deepEqual(rows, [{ at: at(0) }]);
    })
  );
});

for (const delivery of [target, null]) {
  test(`a failed second overlap corrects the last heartbeat ${delivery ? "with delivery" : "without delivery"}`, async () => {
    const started = Deferred.makeUnsafe<undefined>();
    const release = Deferred.makeUnsafe<undefined>();
    const { run, check, assertSample } = await fixture(delivery, () =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.andThen(ready)
      )
    );
    await run(
      Effect.gen(function* contend() {
        const held = yield* Effect.forkChild(check(0));
        yield* Deferred.await(started);
        yield* check(1);
        assertSample(1, true);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE backup AS SELECT at_ms,proof FROM watch_readings`;
        yield* sql`UPDATE watch_readings SET proof='bad' WHERE at_ms=${at(1)}`;
        yield* Effect.flip(check(2));
        assertSample(1, false);
        yield* sql`UPDATE watch_readings SET proof=backup.proof FROM backup WHERE watch_readings.at_ms=backup.at_ms`;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(held);
        assertSample(1, false);
        yield* check(3);
        assertSample(3, true);
      })
    );
  });
}

const replay = async (delivery: Target | null, slow: boolean) => {
  let index = 0;
  const { run, check, reported, config } = await fixture(
    delivery,
    (_, _cutoff, observe) => {
      if (index === 2 || index === 3) {
        return Effect.fail(new PlanTimeout());
      }
      observe?.({
        elapsed: slow && index < 2 ? 15_000 : 8000,
        ready: true,
        deadline: false,
      });
      return ready;
    }
  );
  return await run(
    Effect.gen(function* sequence() {
      const sql = yield* SqlClient.SqlClient;
      const readings = [];
      for (index = 0; index <= 7; index += 1) {
        yield* check(index);
        const { planningWarning, ...flags } = reported();
        const report = config.planning.status(fire(index));
        assert.ok(report);
        assert.equal(report.expiresAt, fire(index) + 120_000);
        assert.equal(
          report.timing !== "clear",
          slow && index >= 1 && index < 6
        );
        if (slow && index === 1) {
          assert.equal(report.timing, 15);
        }
        assert.equal(flags.checkedAt, fire(index));
        assert.equal(flags.healthy, index !== 3);
        assert.equal(
          planningWarning !== undefined,
          slow && index >= 2 && index < 7
        );
        readings.push({
          flags,
          incidents:
            yield* sql`SELECT provider,kind,state,severity,opened_at,updated_at,healthy_samples,revision FROM watch_incidents ORDER BY provider,kind`,
          notices:
            yield* sql`SELECT kind,status,attempts,created_at FROM watch_outbox ORDER BY created_at,kind`,
        });
      }
      return readings;
    })
  );
};
for (const delivery of [null, target]) {
  test(`planning advice leaves heartbeat, incidents and notices unchanged ${delivery ? "with sender" : "without sender"}`, async () => {
    assert.deepEqual(
      await replay(delivery, true),
      await replay(delivery, false)
    );
  });
}
