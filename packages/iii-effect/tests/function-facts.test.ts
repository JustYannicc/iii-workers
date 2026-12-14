// A fact a package sets about the process lands on every function `serve` registers after it.
import assert from "node:assert/strict";

import { Duration, Effect, Layer, Schema, Stream } from "effect";
import { initLoggerLayer, loggerLayer } from "evlog/effect";
import { test } from "vitest";

import {
  defineFunction,
  implement,
  keysGuarded,
  serve,
  setFunctionFact,
} from "../src/index.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { at, guarded } from "./events.ts";
import { fakeSdk } from "./fake-sdk.ts";

const ping = defineFunction({
  description: "Pings.",
  id: "test::ping",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});
const pingLive = implement(ping, () => Effect.succeed({}));

const registered = async () => {
  const sdk = fakeSdk();
  const layer = serve(pingLive).pipe(
    Layer.provideMerge(
      Layer.succeed(
        IIIWorker,
        fromClient(sdk.client, {
          name: "test-worker",
          reconnects: Stream.never,
          shutdownGrace: Duration.zero,
        })
      )
    ),
    Layer.provideMerge(
      Layer.mergeAll(initLoggerLayer({ silent: true }), loggerLayer())
    )
  );
  await Effect.runPromise(Effect.scoped(Layer.build(layer)));
  return at(sdk.registrations.get("test::ping"), "metadata");
};

test("a function fact set before serve is on every function's metadata, beside what the function says", async () => {
  assert.deepEqual(
    await registered(),
    keysGuarded() ? { keys_guarded: true } : undefined
  );
  setFunctionFact("receipt_key", "signed");
  assert.deepEqual(await registered(), guarded({ receipt_key: "signed" }));
  setFunctionFact("receipt_key", "none");
  assert.deepEqual(await registered(), guarded({ receipt_key: "none" }));
});
