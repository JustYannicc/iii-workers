import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { servedConnections, testLayer } from "iii-effect";
import { IIIWorker } from "iii-effect/client";
import { test } from "vitest";

import { ledger } from "../src/worker.ts";

test("Ledger registers only its status, connections, evidence intake, weekly tool report and limited usage comparison without maintenance", async () => {
  const registered: string[] = [];
  const app = ledger(({ name, connections }) => {
    const recording = Layer.effect(
      IIIWorker,
      Effect.gen(function* capture() {
        const worker = yield* IIIWorker;
        return IIIWorker.of({
          ...worker,
          register: (id, handler, options) => {
            registered.push(id);
            return worker.register(id, handler, options);
          },
        });
      })
    ).pipe(Layer.provide(testLayer({ name })));
    assert.ok(connections);
    return servedConnections(connections).pipe(
      Layer.orDie,
      Layer.provideMerge(recording)
    );
  }, false);
  await Effect.runPromise(Effect.scoped(Layer.build(app)));
  assert.deepEqual(registered.toSorted(), [
    "ledger::connections",
    "ledger::evidence::put",
    "ledger::status",
    "ledger::tools::report",
    "ledger::usage::report",
  ]);
});
