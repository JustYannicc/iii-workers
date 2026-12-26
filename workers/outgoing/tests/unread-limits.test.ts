import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed } from "iii-effect/contract";
import { test } from "vitest";

import { settings } from "../src/settings.ts";
import { sweepOnce } from "../src/sweep.ts";
import { layerOf, oneCall, world } from "./stand-ins.ts";

// The configuration worker is away, so nobody knows what a person stored: the defaults could take
// more, or delete sooner, than that.
const unread = (at: ReturnType<typeof world>) =>
  layerOf(
    at,
    {
      intercept: ({ functionId }, proceed) =>
        functionId.startsWith("configuration::")
          ? Effect.fail(
              new CallFailed({ code: "TIMEOUT", functionId, message: "away" })
            )
          : proceed,
    },
    settings.layer
  );

/** Runs `effect` while time passes, so that the wait for the stored settings ends. */
const whileTimePasses = async <A, E>(effect: Effect.Effect<A, E>) =>
  await Effect.runPromise(
    Effect.gen(function* passing() {
      const running = yield* Effect.forkChild(effect);
      while (running.pollUnsafe() === undefined) {
        yield* TestClock.adjust("1 second");
      }
      return yield* Fiber.join(running);
    }).pipe(Effect.provide(TestClock.layer()))
  );

test("nothing is handed on before the stored limits were read", async () => {
  const at = world();
  const result = await whileTimePasses(
    Effect.result(oneCall()).pipe(Effect.provide(unread(at)))
  );
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotPut");
  assert.equal(result.failure.reason, "unavailable");
  assert.deepEqual(at.asked, []);
});

test("nothing is deleted before it is known how long files are kept", async () => {
  const at = world();
  const key = `chats/${"a".repeat(64)}/0b9f7f0e-3f0c-4a55-9d3e-1c1d2f3a4b5c`;
  at.objects.set(key, {
    bytes: new Uint8Array([1]),
    contentType: "application/octet-stream",
    lastModified: new Date(-1000 * 3_600_000).toISOString(),
    metadata: {},
  });
  await whileTimePasses(sweepOnce.pipe(Effect.provide(unread(at))));
  assert.equal(at.objects.size, 1);
});
