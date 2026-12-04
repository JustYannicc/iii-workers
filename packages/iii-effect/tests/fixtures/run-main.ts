// A process for main.test.ts: `refused` runs a worker the engine has refused, `serve` a worker
// that serves until it gets a signal.
import { Effect, Layer, Schema } from "effect";

import { watchConnection } from "../../src/connection.ts";
import {
  defineFunction,
  implement,
  runMain,
  serve,
  testLayer,
} from "../../src/index.ts";
import { fakeSdk } from "../fake-sdk.ts";

const [mode] = process.argv.slice(2);

if (mode === "refused") {
  const sdk = fakeSdk({
    fatal: () =>
      Object.assign(new Error("worker name signalbox-test is taken"), {
        code: "WORKER_NAMESPACE_CONFLICT",
      }),
  });
  runMain(Layer.effectDiscard(Effect.forkScoped(watchConnection(sdk.client))));
} else {
  const wait = defineFunction({
    description: "Waits.",
    id: "test::wait",
    input: Schema.Struct({}),
    output: Schema.Struct({}),
  });
  const ready = Layer.effectDiscard(
    Effect.sync(() => {
      console.log("ready");
    })
  );
  runMain(
    Layer.mergeAll(serve(implement(wait, () => Effect.never)), ready).pipe(
      Layer.provide(testLayer())
    )
  );
}
