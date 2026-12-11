// `effect/workers` on Node worker threads (`NodeWorker`, `NodeWorkerRunner`) from handlers served on
// `testLayer`: a thread started for one invocation, and one the worker keeps; when each one ends.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker as Thread } from "node:worker_threads";

import { NodeWorker } from "@effect/platform-node";
import { Context, Deferred, Effect, Exit, Layer, Schema } from "effect";
import { Worker } from "effect/workers";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  serve,
} from "iii-effect";

import { eventOf, runServed } from "./support/in-process-served.ts";
import type { Squared } from "./support/in-process-thread.ts";
import { untilAsync } from "./support/wait.ts";

const THREAD = new URL("support/in-process-thread.ts", import.meta.url);

/** Spawns threads of the squaring script and keeps each one's exit code (-1 while it runs). */
const threads = () => {
  const exits: number[] = [];
  const layer = NodeWorker.layer(() => {
    const index = exits.push(-1) - 1;
    const thread = new Thread(THREAD);
    thread.once("exit", (code) => {
      exits[index] = code;
    });
    return thread;
  });
  return { exits, layer };
};

/** Sends one number to a thread and waits for its answer, running the thread meanwhile. */
const ask = (worker: Worker.Worker<Squared, number>, value: number) =>
  Effect.gen(function* askThread() {
    const answer = yield* Deferred.make<Squared>();
    yield* worker.send(value);
    return yield* Effect.raceFirst(
      worker.run((reply) => Deferred.succeed(answer, reply)),
      Deferred.await(answer)
    );
  });

const square = defineFunction({
  description: "Squares a number on a worker thread.",
  id: "effx-in-process::square",
  input: Schema.Struct({ value: Schema.Finite }),
  output: Schema.Struct({ square: Schema.Finite, thread: Schema.Int }),
});

const squareOnNewThread = implement(square, ({ value }) =>
  Effect.gen(function* squareIt() {
    const platform = yield* Worker.WorkerPlatform;
    const worker = yield* platform.spawn<Squared, number>(0);
    const reply = yield* ask(worker, value);
    (yield* EvlogLogger).set({ thread: { id: reply.threadId } });
    return { square: reply.square, thread: reply.threadId };
  }).pipe(Effect.orDie)
);

await test("a handler runs work on a worker thread, which exits when its run ends", async () => {
  const { exits, layer } = threads();
  const { events, exit } = await runServed(
    serve(squareOnNewThread).pipe(Layer.provide(layer)),
    call(square, { value: 7 })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.square, 49);
  assert.notEqual(exit.value.thread, 0);
  // Asked to close when `run` was interrupted, the thread ends on its own (code 0, not terminated).
  await untilAsync(
    "the thread exits",
    () => exits[0] !== -1,
    () => exits
  );
  assert.deepEqual(exits, [0]);
  // The wide event carries what the handler put there; nothing of the thread's own.
  assert.deepEqual(eventOf(events, square.id).thread, {
    id: exit.value.thread,
  });
});

/** A thread the worker keeps for all invocations, closed with the worker. */
class Squarer extends Context.Service<
  Squarer,
  { readonly square: (value: number) => Effect.Effect<Squared> }
>()("effx/Squarer") {}

const keptThread = Layer.effect(
  Squarer,
  Effect.gen(function* keepThread() {
    const platform = yield* Worker.WorkerPlatform;
    const worker = yield* platform.spawn<Squared, number>(0);
    const waiting: Deferred.Deferred<Squared>[] = [];
    yield* Effect.forkScoped(
      worker.run((reply) =>
        Effect.suspend(() => {
          const next = waiting.shift();
          return next === undefined
            ? Effect.void
            : Deferred.succeed(next, reply);
        })
      )
    );
    return {
      // One at a time: answers come back in the order sent.
      square: (value: number) =>
        Effect.gen(function* squareOnKept() {
          const answer = yield* Deferred.make<Squared>();
          waiting.push(answer);
          yield* Effect.orDie(worker.send(value));
          return yield* Deferred.await(answer);
        }),
    };
  })
);

const squareOnKeptThread = implement(square, ({ value }) =>
  Effect.gen(function* squareIt() {
    const reply = yield* (yield* Squarer).square(value);
    return { square: reply.square, thread: reply.threadId };
  })
);

await test("a thread the worker keeps serves every invocation and exits when the worker stops", async () => {
  const { exits, layer } = threads();
  let whileRunning: number[] = [];
  const { exit } = await runServed(
    serve(squareOnKeptThread).pipe(
      Layer.provide(keptThread),
      Layer.provide(layer)
    ),
    Effect.gen(function* twoCalls() {
      const first = yield* call(square, { value: 2 });
      const second = yield* call(square, { value: 3 });
      whileRunning = [...exits];
      return [first, second];
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [first, second] = exit.value;
  assert.equal(first?.square, 4);
  assert.equal(second?.square, 9);
  assert.equal(first?.thread, second?.thread);
  assert.deepEqual(whileRunning, [-1]);
  await untilAsync(
    "the kept thread exits",
    () => exits[0] !== -1,
    () => exits
  );
  assert.deepEqual(exits, [0]);
});
