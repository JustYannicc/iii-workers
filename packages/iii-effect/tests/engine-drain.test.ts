// The engine drain under a served function: a send that fails or never settles stays out of the
// invocation, whose answer comes back as it would without it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import { Duration, Effect, Layer, Schema, Stream } from "effect";
import { initLoggerLayer, loggerLayer } from "evlog/effect";

import { engineDrain } from "../src/event-record.ts";
import { defineFunction, implement, serve } from "../src/index.ts";
import type { CallVoid } from "../src/sdk-client.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { fakeSdk } from "./fake-sdk.ts";

const greet = defineFunction({
  description: "Greets.",
  id: "test::greet",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ greeting: Schema.String }),
});

/** Serve `test::greet` with the engine drain over `send`, then call it once, as the engine would. */
const callWith = async (send: CallVoid) => {
  const sdk = fakeSdk();
  const worker = fromClient(sdk.client, {
    name: "test-worker",
    reconnects: Stream.never,
    shutdownGrace: Duration.zero,
  });
  const served = serve(
    implement(greet, ({ name }) => Effect.succeed({ greeting: `Hi ${name}` }))
  ).pipe(
    Layer.provideMerge(Layer.succeed(IIIWorker, worker)),
    Layer.provideMerge(
      Layer.mergeAll(
        initLoggerLayer({
          drain: engineDrain({
            connected: () => true,
            reconnects: () => 0,
            send,
          }),
          silent: true,
        }),
        loggerLayer()
      )
    )
  );
  const answer = Effect.promise(
    async () =>
      await sdk.client.call({
        function_id: greet.id,
        payload: { name: "Ada" },
      })
  );
  return await Effect.runPromise(
    Effect.scoped(Effect.andThen(Layer.build(served), answer)).pipe(
      Effect.timeout(Duration.seconds(2))
    )
  );
};

await test("a send that rejects leaves the invocation's answer as it was, and says so on stderr", async () => {
  const reported: unknown[][] = [];
  const original = console.error;
  // oxlint-disable-next-line landmines/no-test-doubles -- observes what the drain prints to stderr, which is the behaviour under test; nothing the drain depends on is replaced
  console.error = (...line: unknown[]) => {
    reported.push(line);
  };
  try {
    const answer = await callWith(async () => {
      await Promise.resolve();
      throw new Error("engine gone");
    });
    assert.deepEqual(answer, { greeting: "Hi Ada" });
    await tick();
  } finally {
    console.error = original;
  }
  assert.equal(reported.length, 1);
  assert.equal(reported[0]?.[0], "[iii-effect] engine::log::info failed:");
});

await test("a send that never settles does not hold the answer back", async () => {
  let tried = 0;
  const answer = await callWith(async () => {
    tried += 1;
    await Promise.withResolvers<never>().promise;
  });
  assert.deepEqual(answer, { greeting: "Hi Ada" });
  assert.equal(tried, 1);
});
