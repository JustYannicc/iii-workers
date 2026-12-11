// A worker thread for the in-process tests: squares each number it is sent, until the parent
// closes it, then exits on its own.
import { threadId } from "node:worker_threads";

import { NodeWorkerRunner } from "@effect/platform-node";
import { Effect } from "effect";
import { WorkerRunner } from "effect/workers";

export interface Squared {
  readonly square: number;
  readonly threadId: number;
}

const squares = Effect.gen(function* runSquares() {
  const platform = yield* WorkerRunner.WorkerRunnerPlatform;
  const runner = yield* platform.start<Squared, number>();
  yield* runner.run((port, value) =>
    runner.send(port, { square: value * value, threadId })
  );
}).pipe(Effect.provide(NodeWorkerRunner.layer));

Effect.runFork(squares);
