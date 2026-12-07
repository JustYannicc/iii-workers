// How a run ends when something other than its body decides: an unsafe interrupt, a finalizer of
// an earlier run that dies, a result its schema refuses, the layer closing, the run that woke it.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Schema,
} from "effect";
import {
  Activity,
  DurableDeferred,
  Workflow,
  WorkflowEngine,
} from "effect/workflow";
import { CallFailed, memoryState } from "iii-effect";

import {
  attention,
  boot,
  bounded,
  execution,
  keysIn,
  recordAt,
  until,
} from "./harness.ts";
import { field } from "./lost.ts";
import type { Sent } from "./lost.ts";

const Gate = DurableDeferred.make("gate");

const Blocked = Workflow.make("Blocked", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
});
const started = { latch: Deferred.makeUnsafe<undefined>() };
const BlockedLive = Blocked.toLayer(() =>
  Activity.make({
    execute: Deferred.succeed(started.latch, undefined).pipe(
      Effect.andThen(Effect.never)
    ),
    name: "blocked",
  })
);

await test("interruptUnsafe ends a run mid-activity without waiting for a sweep", async () => {
  const state = memoryState();
  const worker = await boot(BlockedLive, { state });
  const id = await worker.run(Blocked.execute({ id: "u1" }, { discard: true }));
  await worker.run(Deferred.await(started.latch));
  await worker.run(
    Effect.gen(function* interruptHard() {
      const engine = yield* WorkflowEngine.WorkflowEngine;
      yield* engine.interruptUnsafe(Blocked, id);
    })
  );
  await until(
    "the interrupt to be recorded",
    () => keysIn(state, attention).length === 0
  );
  const polled = await worker.run(Blocked.poll(id));
  assert.ok(Option.isSome(polled) && polled.value._tag === "Complete");
  assert.ok(Exit.hasInterrupts(polled.value.exit));
  await worker.close();
});

const Finalized = Workflow.make("Finalized", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
});
const runs = { count: 0 };
const FinalizedLive = Finalized.toLayer(() =>
  Effect.gen(function* finalized() {
    runs.count += 1;
    if (runs.count === 1) {
      yield* Workflow.addFinalizer(() => Effect.die("finalizer defect"));
    }
    yield* DurableDeferred.await(Gate);
  })
);

await test("a finalizer of an earlier run that dies completes the execution with the defect", async () => {
  const state = memoryState();
  const worker = await boot(FinalizedLive, { state });
  const id = await worker.run(
    Finalized.execute({ id: "f1" }, { discard: true })
  );
  await until("the run to park", () => keysIn(state, attention).length === 0);
  const token = DurableDeferred.tokenFromExecutionId(Gate, {
    executionId: id,
    workflow: Finalized,
  });
  await worker.run(DurableDeferred.succeed(Gate, { token, value: undefined }));
  const exit = await bounded(
    "the execution to complete",
    worker.run(Effect.exit(Finalized.execute({ id: "f1" })))
  );
  assert.ok(Exit.isFailure(exit) && Cause.hasDies(exit.cause));
  await until("the run row to go", () => keysIn(state, attention).length === 0);
  await worker.close();
});

const Misfit = Workflow.make("Misfit", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.Int,
});
const MisfitLive = Misfit.toLayer(() => Effect.succeed(1.5));

await test("a result its schema refuses completes the execution with a defect", async () => {
  const state = memoryState();
  const worker = await boot(MisfitLive, { state });
  const exit = await bounded(
    "the execution to complete",
    worker.run(Effect.exit(Misfit.execute({ id: "m1" })))
  );
  assert.ok(Exit.isFailure(exit) && Cause.hasDies(exit.cause));
  await until("the run row to go", () => keysIn(state, attention).length === 0);
  await worker.close();
});

await test("closing the layer interrupts a caller waiting on a run", async () => {
  const state = memoryState();
  const running = Promise.withResolvers<undefined>();
  const worker = await boot(
    Blocked.toLayer(() =>
      Effect.sync(() => {
        running.resolve(undefined);
      }).pipe(Effect.andThen(Effect.never))
    ),
    { state }
  );
  const waiting = Effect.runFork(
    Effect.exit(Blocked.execute({ id: "s1" })).pipe((effect) =>
      Effect.promise(async () => await worker.run(effect))
    )
  );
  await running.promise;
  await worker.close();
  const exit = await bounded(
    "the waiting caller",
    Effect.runPromise(Fiber.join(waiting))
  );
  assert.ok(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
});

const Retried = Workflow.make("Retried", {
  idempotencyKey: ({ parentId }) => parentId,
  payload: { parentId: Schema.String },
});
const Careful = Workflow.make("Careful", {
  error: Schema.String,
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
}).annotate(Workflow.SuspendOnFailure, true);
const CarefulLive = Layer.mergeAll(
  // The child, started inside the parent's Activity.retry, completes the parent's gate.
  Retried.toLayer(({ parentId }) =>
    DurableDeferred.succeed(Gate, {
      token: DurableDeferred.tokenFromExecutionId(Gate, {
        executionId: parentId,
        workflow: Careful,
      }),
      value: undefined,
    })
  ),
  Careful.toLayer((_, parentId) =>
    Retried.execute({ parentId }, { discard: true }).pipe(
      Activity.retry({ times: 1 }),
      Effect.andThen(DurableDeferred.await(Gate)),
      Effect.andThen(Effect.fail("after the retry"))
    )
  )
);

await test("a run woken from inside another run's Activity.retry still suspends on its failure", async () => {
  const state = memoryState();
  const worker = await boot(CarefulLive, { state });
  const id = await worker.run(Careful.execute({ id: "c1" }, { discard: true }));
  await until("the failure to be recorded", () =>
    JSON.stringify(recordAt(state, execution(id), "exec")).includes('"failed"')
  );
  const polled = await worker.run(Careful.poll(id));
  assert.ok(
    Option.isSome(polled) &&
      polled.value._tag === "Suspended" &&
      polled.value.failed === true
  );
  await worker.close();
});

// Closing the layer while `execute` is still starting the execution: each call of the start is
// held until the layer has closed, then answered (`proceed`) or failed with every later call, as
// a connection closed with the worker would fail them.
const Stalled = Workflow.make("Stalled", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
});
const FLUSH = "test::state::compare-and-set";
const startPoints: Record<string, (sent: Sent, last: string) => boolean> = {
  "exec read": (sent) =>
    sent.functionId === "state::get" && sent.key === "exec",
  "exec write": (sent) =>
    sent.functionId === "state::compare-and-set" && sent.key === "exec",
  "flush after exec": (sent, last) =>
    sent.functionId === FLUSH && last === "state::compare-and-set exec",
  "interrupt signal read": (sent) =>
    sent.functionId === "state::get" &&
    sent.key === "def/Workflow/InterruptSignal",
  "run row write": (sent) =>
    sent.functionId === "state::compare-and-set" && sent.key.startsWith("run/"),
};

const describeExit = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return Cause.hasInterruptsOnly(exit.cause)
    ? "interrupted"
    : `failed: ${Cause.pretty(exit.cause).split("\n")[0]}`;
};

const closeDuring = async (point: string, then: "proceed" | "fail") => {
  const state = memoryState();
  const held = {
    closed: Promise.withResolvers<undefined>(),
    entered: Promise.withResolvers<undefined>(),
    isClosed: false,
    last: "",
    on: false,
  };
  const writesAfterClose: string[] = [];
  const pick = startPoints[point];
  const worker = await boot(
    Stalled.toLayer(() => Effect.never),
    {
      defaults: true,
      engine: { retryJournalFor: "200 millis", sweep: false },
      intercept: (made, proceed) =>
        Effect.gen(function* holdOne() {
          const sent = {
            functionId: made.functionId,
            key: String(field(made.payload, "key")),
            payload: made.payload,
          };
          if (held.on && pick?.(sent, held.last) === true) {
            held.on = false;
            held.entered.resolve(undefined);
            yield* Effect.promise(async () => {
              await held.closed.promise;
            });
          }
          if (held.isClosed && then === "fail") {
            return yield* new CallFailed({
              code: "connection_closed",
              functionId: made.functionId,
              message: "the worker's connection closed",
            });
          }
          if (held.isClosed && sent.functionId !== "state::get") {
            writesAfterClose.push(`${sent.functionId} ${sent.key}`);
          }
          // The start's own journal calls; the worker's other calls interleave with them.
          if (
            sent.functionId.startsWith("state::") ||
            sent.functionId === FLUSH
          ) {
            held.last = `${sent.functionId} ${sent.key}`;
          }
          if (sent.functionId === "state::claim-namespace") {
            return { claimed: true };
          }
          if (sent.functionId === FLUSH) {
            return { durable: true, swapped: true };
          }
          return yield* proceed;
        }),
      state,
    }
  );
  held.on = true;
  const caller = worker.run(Effect.exit(Stalled.execute({ id: "z1" })));
  await bounded(`the start to reach the ${point}`, held.entered.promise);
  await worker.close();
  held.isClosed = true;
  held.closed.resolve(undefined);
  const exit = await bounded(
    `the caller closed during ${point} / ${then}`,
    caller
  );
  return { exit: describeExit(exit), writesAfterClose };
};

await test("closing the layer while execute starts the execution interrupts the caller at every point", async (context) => {
  const outcomes: string[] = [];
  for (const point of Object.keys(startPoints)) {
    for (const then of ["proceed", "fail"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one layer at a time
      const { exit, writesAfterClose } = await closeDuring(point, then);
      outcomes.push(
        `${point} / ${then}: ${exit}; written after close: ${writesAfterClose.join(", ") || "nothing"}`
      );
    }
  }
  context.diagnostic(outcomes.join("\n"));
  for (const outcome of outcomes) {
    assert.match(outcome, /: interrupted;/u);
  }
});
