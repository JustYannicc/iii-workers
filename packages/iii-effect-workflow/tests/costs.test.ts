// What a step costs in calls to the state worker, counted by a stand-in that records them.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Schema } from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";

import {
  attention,
  boot,
  count,
  execution,
  keysIn,
  ran,
  recordAt,
  stateWith,
  until,
} from "./harness.ts";
import type { StateCall } from "./harness.ts";
import { Sleeper, SleeperLive } from "./workflows.ts";

const Steps = Workflow.make("Steps", {
  idempotencyKey: ({ id }) => id,
  payload: { activities: Schema.Int, id: Schema.String },
});
const StepsLive = Steps.toLayer(({ activities }) =>
  Effect.gen(function* steps() {
    for (let step = 0; step < activities; step += 1) {
      yield* Activity.make({ execute: Effect.void, name: `step ${step}` });
    }
  })
);

const Wait = DurableDeferred.make("wait");
const Waits = Workflow.make("Waits", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
});
const WaitsLive = Waits.toLayer(() => DurableDeferred.await(Wait));

const counting = (real: MemoryState, calls: StateCall[]) =>
  stateWith(real, (seen) => {
    calls.push(seen);
    return true;
  });

const runSteps = async (activities: number) => {
  const real = memoryState();
  const calls: StateCall[] = [];
  const worker = await boot(StepsLive, {
    state: counting(real, calls),
  });
  await worker.run(Steps.execute({ activities, id: `s${activities}` }));
  await until("the run row to go", () => keysIn(real, attention).length === 0);
  await worker.close();
  return calls.length;
};

await test("each new activity costs a read and a set-if-absent", async (context) => {
  const none = await runSteps(0);
  const one = await runSteps(1);
  const three = await runSteps(3);
  context.diagnostic(
    `state calls: execution with no step ${none}, 1 activity ${one}, 3 activities ${three}`
  );
  assert.equal(one - none, 2);
  assert.equal(three - one, 4);
});

await test("a deferred completed from outside costs a fixed number of calls", async (context) => {
  const real = memoryState();
  const calls: StateCall[] = [];
  const worker = await boot(WaitsLive, {
    state: counting(real, calls),
  });
  const executionId = await worker.run(
    Waits.execute({ id: "w1" }, { discard: true })
  );
  await until("the run to park", () => keysIn(real, attention).length === 0);
  const parked = calls.length;
  const token = DurableDeferred.tokenFromExecutionId(Wait, {
    executionId,
    workflow: Waits,
  });
  await worker.run(DurableDeferred.done(Wait, { exit: Exit.void, token }));
  await worker.run(Waits.execute({ id: "w1" }));
  await until("the run row to go", () => keysIn(real, attention).length === 0);
  context.diagnostic(
    `state calls: start until parked ${parked}; completion until complete ${calls.length - parked}: ${calls
      .slice(parked)
      .map((call) => `${call.fn} ${call.key}`)
      .join(", ")}`
  );
  assert.ok(calls.length - parked <= 9);
  await worker.close();
});

const reads = (calls: readonly StateCall[], key: string) =>
  calls.filter((call) => call.fn === "get" && call.key === key).length;

await test("a fired clock is read once in the replay it wakes", async () => {
  ran.clear();
  const real = memoryState();
  const calls: StateCall[] = [];
  const worker = await boot(SleeperLive, { state: counting(real, calls) });
  await worker.run(Sleeper.execute({ id: "c1" }, { discard: true }));
  await until("the nap to end", () => count("after nap") === 1);
  await until("the run row to go", () => keysIn(real, attention).length === 0);
  // Before it fires: `scheduleClock`, then the await that suspends. After: one read for both.
  assert.equal(reads(calls, "def/DurableClock/nap"), 3);
  await worker.close();
});

await test("an interrupt does not read back the signal it recorded", async () => {
  const real = memoryState();
  const calls: StateCall[] = [];
  const worker = await boot(WaitsLive, { state: counting(real, calls) });
  const executionId = await worker.run(
    Waits.execute({ id: "i1" }, { discard: true })
  );
  await until("the run to park", () => keysIn(real, attention).length === 0);
  const parked = calls.length;
  await worker.run(Waits.interrupt(executionId));
  await until("the interrupt to complete", () =>
    JSON.stringify(recordAt(real, execution(executionId), "exec")).includes(
      '"Complete"'
    )
  );
  await until("the run row to go", () => keysIn(real, attention).length === 0);
  assert.equal(reads(calls.slice(parked), "def/Workflow/InterruptSignal"), 0);
  await worker.close();
});
