import assert from "node:assert/strict";
import { MessageChannel } from "node:worker_threads";

import { Effect, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { requestRenewals } from "../src/quota-renewals.ts";

test("a late writer reply cannot authorize the next capture", async ({
  onTestFinished,
}) => {
  const { port1, port2 } = new MessageChannel();
  onTestFinished(() => {
    port1.close();
    port2.close();
  });
  const read = Schema.decodeUnknownSync(
    Schema.Struct({ renewals: Schema.String })
  );
  const request = Effect.callback<string>((resume) => {
    port1.once("message", (message: { readonly renewals: string }) => {
      resume(Effect.succeed(read(message).renewals));
    });
  });
  await Effect.runPromise(
    Effect.gen(function* lateReply() {
      const first = yield* Effect.forkChild(requestRenewals(port2));
      const old = yield* request;
      yield* TestClock.adjust(1000);
      assert.equal(yield* Fiber.join(first), null);
      assert.equal(port2.listenerCount("message"), 0);
      const second = yield* Effect.forkChild(requestRenewals(port2));
      const current = yield* request;
      assert.notEqual(old, current);
      port1.postMessage({ renewals: old, holds: [] });
      port1.postMessage({
        renewals: current,
        holds: [{ slot: 0, occurrence: "invalid" }],
      });
      port1.postMessage({ renewals: current, holds: null });
      assert.equal(yield* Fiber.join(second), null);
      assert.equal(port2.listenerCount("message"), 0);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});
