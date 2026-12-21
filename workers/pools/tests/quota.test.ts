import assert from "node:assert/strict";

import { Effect, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { awaitQuotaExit } from "../src/quota.ts";

test("a silent sampler times out during startup, between ticks or inside a capture", async () => {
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
          yield* TestClock.adjust(60_000);
          if (phase !== "waiting") {
            yield* Queue.offer(progress, phase);
          }
        }
        if (phase === "exited") {
          yield* Fiber.join(monitor);
          continue;
        }
        yield* TestClock.adjust(29_999);
        assert.equal(monitor.pollUnsafe(), undefined);
        yield* TestClock.adjust(1);
        assert.equal(
          yield* Effect.flip(Fiber.join(monitor)),
          phase === "startup" ? "database_unavailable" : "capture_unconfirmed"
        );
      }
    }).pipe(Effect.provide(TestClock.layer()))
  );
});
