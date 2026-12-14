// What every installed worker says it needs to be connected, as the Connections page reads it: each
// worker the engine lists is asked for its `<worker>::connections`; one that serves none is left out.
import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import { createLogger } from "evlog";
import {
  connectionsContract,
  EvlogLogger,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { test } from "vitest";

import { workersList } from "../src/callees.ts";
import { listConnectionsLive } from "../src/connections-list.ts";

/** The engine lists these workers; `greeter` and `exa` declare, `configuration` serves none. */
const engine = Layer.mergeAll(
  serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [
          { name: "exa", status: "connected" },
          { name: "greeter", status: "connected" },
          { name: "configuration", status: "available" },
          { name: null, status: "connected" },
        ],
      })
    )
  ),
  serve(
    implement(connectionsContract("exa"), () =>
      Effect.succeed({ needs: ["account" as const] })
    )
  ),
  serve(
    implement(connectionsContract("greeter"), () =>
      Effect.succeed({ needs: [] })
    )
  )
).pipe(Layer.provideMerge(testLayer({ name: "connect" })));

test("each installed worker's declaration is listed, and a worker that serves none is left out", async () => {
  const exit = await Effect.runPromiseExit(
    listConnectionsLive.handler({}).pipe(
      Effect.provide(
        Layer.merge(
          engine,
          Layer.sync(EvlogLogger, () => createLogger())
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    workers: [
      { needs: ["account"], worker: "exa" },
      { needs: [], worker: "greeter" },
    ],
  });
});
