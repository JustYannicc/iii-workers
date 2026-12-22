import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";

import { Effect, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { awaitQuotaExit, superviseQuota } from "../src/quota.ts";

const child = new URL(
  `data:text/javascript,${encodeURIComponent(`
  import { parentPort } from "node:worker_threads";
  parentPort.postMessage("waiting");
  parentPort.postMessage({pid:1,a:2,b:3});
  parentPort.once("message", shared => {
    if (shared) {
      parentPort.postMessage("waiting");
      parentPort.postMessage("waiting");
    }
    parentPort.close();
  });
`)}`
);

test("only a verified first wait marks a sampler started or restarted", async () => {
  const states: string[] = [];
  const run = (progress: boolean, firstChild: boolean) =>
    superviseQuota(
      () => new Worker(child, { execArgv: [], env: {} }),
      firstChild,
      (state) => {
        states.push(state);
      },
      {
        confirm: () => Effect.succeed(progress),
        renewals: () => Effect.void,
      }
    );

  assert.equal(await Effect.runPromise(run(false, false)), "exited");
  assert.deepEqual(states, []);
  assert.equal(await Effect.runPromise(run(true, true)), "exited");
  assert.deepEqual(states, [
    "sampler_started",
    "sampler_waiting",
    "sampler_waiting",
  ]);
  assert.equal(await Effect.runPromise(run(true, false)), "exited");
  assert.deepEqual(states.slice(3), [
    "sampler_restarted",
    "sampler_waiting",
    "sampler_waiting",
  ]);
});

test("sampler timeouts preserve their actual progress phase", async () => {
  await Effect.runPromise(
    Effect.gen(function* checkDeadlines() {
      for (const phase of [
        "startup",
        "waiting",
        "sampling",
        "exited",
      ] as const) {
        const progress = yield* Queue.unbounded<
          "waiting" | "sampling" | "exited"
        >();
        const monitor = yield* Effect.forkChild(awaitQuotaExit(progress));
        if (phase !== "startup") {
          yield* TestClock.adjust(29_000);
          yield* Queue.offer(progress, "waiting");
          if (phase === "waiting") {
            yield* TestClock.adjust(89_999);
            assert.equal(monitor.pollUnsafe(), undefined);
            yield* TestClock.adjust(1);
            assert.equal(
              yield* Effect.flip(Fiber.join(monitor)),
              "sampler_tick_timeout"
            );
            continue;
          }
          yield* TestClock.adjust(60_000);
          if (phase === "exited") {
            yield* Queue.offer(progress, "exited");
            yield* Fiber.join(monitor);
            continue;
          }
          yield* Queue.offer(progress, "sampling");
        }
        yield* TestClock.adjust(29_999);
        assert.equal(monitor.pollUnsafe(), undefined);
        yield* TestClock.adjust(1);
        assert.equal(
          yield* Effect.flip(Fiber.join(monitor)),
          phase === "startup"
            ? "sampler_startup_timeout"
            : "sampler_capture_timeout"
        );
      }
    }).pipe(Effect.provide(TestClock.layer()))
  );
});
