// Whether the engine took a worker's functions: a refusal is one failed event, and a function
// held under the name III_WORKER_NAME gives this process is its own, not a refusal.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ConfigProvider,
  Duration,
  Effect,
  Layer,
  Schema,
  Stream,
} from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";

import { defineFunction, implement, serve } from "../src/index.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { fakeSdk } from "./fake-sdk.ts";
import { settle } from "./sessions.ts";

const ping = defineFunction({
  description: "Answers.",
  id: "test::ping",
  input: Schema.Struct({}),
  output: Schema.Struct({}),
});

/** Serve test::ping as `test-worker` on an engine that says `owner` holds it. */
const refusals = async (owner: string, env: Record<string, string> = {}) => {
  const events: WideEvent[] = [];
  const sdk = fakeSdk({
    builtins: {
      "engine::functions::list": () => ({
        functions: [{ function_id: ping.id, worker_name: owner }],
      }),
    },
  });
  const layer = serve(implement(ping, () => Effect.succeed({}))).pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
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
      Layer.mergeAll(
        initLoggerLayer({
          drain: ({ event }) => {
            events.push(event);
          },
          silent: true,
        }),
        loggerLayer()
      )
    )
  );
  await Effect.runPromise(
    Effect.scoped(Layer.build(layer).pipe(Effect.andThen(settle)))
  );
  return events.filter((event) => event.failure === "FunctionsRefused");
};

await test("a function another worker holds is a refusal", async () => {
  const other = await refusals("someone-else");
  assert.equal(other.length, 1);
});

await test("a function held under this process's III_WORKER_NAME is its own", async () => {
  const own = await refusals("test-worker-b", {
    III_WORKER_NAME: "test-worker-b",
  });
  assert.equal(own.length, 0);
});
