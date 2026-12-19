import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { testLayer, waitFor } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { auditTransitions, monitorAudit } from "../src/team/audit-health.ts";

test("an unavailable or timed-out projection stays degraded until a healthy sample", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "audit-health-"));
  const file = path.join(dir, "audit.json");
  let reading: Effect.Effect<boolean, string> = Effect.succeed(false);
  const sample = auditTransitions(
    Effect.suspend(() => reading),
    file
  );
  const check = (checkedAt: number, healthy: boolean) =>
    Effect.gen(function* checkFile() {
      const raw = yield* Effect.promise(
        async () => await readFile(file, "utf-8")
      );
      assert.equal(raw, JSON.stringify({ checkedAt, healthy }));
    });
  try {
    await Effect.runPromise(
      Effect.gen(function* exercise() {
        yield* TestClock.setTime(100);
        assert.equal(yield* sample, null);
        yield* check(100, true);
        reading = Effect.never;
        const pending = yield* Effect.forkChild(sample);
        yield* TestClock.testClockWith((clock) =>
          waitFor("audit read deadline", () =>
            clock.stateUnsafe().sleeps.some(([at]) => at === 1100)
          )
        );
        yield* TestClock.setTime(1099);
        yield* check(100, true);
        yield* TestClock.setTime(1100);
        assert.equal(yield* Fiber.join(pending), "degraded");
        yield* check(1100, false);
        reading = Effect.fail("unavailable detail");
        yield* TestClock.setTime(31_100);
        assert.equal(yield* sample, null);
        yield* check(31_100, false);
        reading = Effect.succeed(true);
        assert.equal(yield* sample, null);
        reading = Effect.succeed(false);
        yield* TestClock.setTime(61_100);
        assert.equal(yield* sample, "recovered");
        yield* check(61_100, true);
        assert.equal(yield* sample, null);
      }).pipe(Effect.provide(TestClock.layer()))
    );
    const metadata = await stat(file);
    assert.equal(metadata.mode % 512, 0o600);
    assert.deepEqual(await readdir(dir), ["audit.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  // File availability does not change the projection's transition.
  reading = Effect.succeed(true);
  assert.equal(await Effect.runPromise(sample), "degraded");
});

test("the monitor refreshes an unavailable reading every 30 seconds", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "audit-health-"));
  const file = path.join(dir, "audit.json");
  // The engine adapter can speak the PostgreSQL dialect. It must never
  // receive the lease parameters, even when the task directory is valid.
  const db = databaseInMemory();
  const environment = Layer.merge(
    TestClock.layer(),
    Layer.merge(sqlLayer({ dialect: "postgres" }), db.layer).pipe(
      Layer.provide(testLayer())
    )
  );
  const tick = (at: number, expected: number) =>
    Effect.gen(function* readTick() {
      yield* TestClock.setTime(at);
      yield* TestClock.testClockWith((clock) =>
        waitFor("the next audit sample", () =>
          clock
            .stateUnsafe()
            .sleeps.some(([time]) => time === expected + 30_000)
        )
      );
      const raw = yield* Effect.promise(
        async () => await readFile(file, "utf-8")
      );
      assert.equal(
        raw,
        JSON.stringify({ checkedAt: expected, healthy: false })
      );
    });
  try {
    await Effect.runPromise(
      Effect.gen(function* exercise() {
        yield* TestClock.setTime(100);
        const monitor = yield* Effect.forkChild(
          monitorAudit({ pool: "pool", owner: "writer", generation: 1 }, file)
        );
        yield* tick(100, 100);
        yield* tick(30_099, 100);
        yield* tick(30_100, 30_100);
        yield* Fiber.interrupt(monitor);
      }).pipe(Effect.provide(environment))
    );
    assert.deepEqual(db.calls, []);
  } finally {
    db.main.close();
    await rm(dir, { recursive: true, force: true });
  }
});
