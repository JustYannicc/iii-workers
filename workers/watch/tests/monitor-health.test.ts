import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";

import { Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { createLogger } from "evlog";
import { EvlogLogger } from "iii-effect";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize as initializeLedger } from "ledger/ingest";
import { afterAll, onTestFinished, test } from "vitest";

import { initializeHistory } from "../src/aliases.ts";
import { PlanTimeout } from "../src/monitor-plan.ts";
import type { MonitorRead } from "../src/monitor-plan.ts";
import { checkMinute, setup } from "../src/monitor.ts";
import type { Target } from "../src/notice.ts";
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

const fixture = async (delivery: Target | null, readPlan: MonitorRead) => {
  const db = await template.clone();
  onTestFinished(async () => {
    await db.close();
  });
  const run = async <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    await Effect.runPromise(effect.pipe(Effect.provide(pgliteClient(db))));
  let sample: { healthy: boolean; checkedAt: number } | undefined;
  const config = await run(
    Effect.gen(function* prepare() {
      yield* createLeaseTable;
      yield* initializeHistory;
      yield* initializeLedger;
      const token = yield* acquire(pool, randomUUID(), 120_000);
      const monitor = {
        ...task(token),
        inventory: undefined,
        delivery,
        readPlan,
        observe: (reading: { healthy: boolean; checkedAt: number }) => {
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
  return { run, check, assertSample };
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
