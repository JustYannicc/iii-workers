// Workflow.SuspendOnFailure on this engine: a run that fails parks with `failed: true` in its
// `exec` record, no sweep and no completion replays it, in this process or the next, and only
// `resume` does.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";

import {
  attention,
  boot,
  bump,
  count,
  execution,
  keysIn,
  ran,
  recordAt,
  until,
} from "./harness.ts";
import { field } from "./lost.ts";
import { Approval } from "./workflows.ts";

class Broken extends Schema.TaggedError<Broken>()("Broken", {}) {}

/** Whether the body's code (not an activity) fails this time. */
const fault = { on: true };

const Fragile = Workflow.make("Fragile", {
  error: Broken,
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
}).annotate(Workflow.SuspendOnFailure, true);

const FragileLive = Fragile.toLayer(() =>
  Effect.gen(function* fragile() {
    yield* bump("body");
    yield* Activity.make({ execute: bump("prepare"), name: "prepare" });
    if (fault.on) {
      return yield* new Broken();
    }
    const approver = yield* DurableDeferred.await(Approval);
    return `approved by ${approver}`;
  })
);

const stored = (state: MemoryState, executionId: string) =>
  field(recordAt(state, execution(executionId), "exec"), "result");

const parkedFailed = (state: MemoryState, executionId: string) => () =>
  field(stored(state, executionId), "failed") === true &&
  keysIn(state, attention).length === 0;

await test("SuspendOnFailure parks a failed run; sweeps, a completion and a restart leave it; resume replays it", async () => {
  ran.clear();
  fault.on = true;
  const state = memoryState();
  const first = await boot(FragileLive, { state });
  const executionId = await first.run(
    Fragile.execute({ id: "s1" }, { discard: true })
  );
  await until("the failed run to park", parkedFailed(state, executionId), () =>
    stored(state, executionId)
  );
  assert.equal(field(stored(state, executionId), "_tag"), "Suspended");
  assert.deepEqual(await first.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  // A completion is recorded but starts nothing: the execution waits for a person.
  const token = DurableDeferred.tokenFromExecutionId(Approval, {
    executionId,
    workflow: Fragile,
  });
  await first.run(DurableDeferred.succeed(Approval, { token, value: "ada" }));
  await until(
    "the completion's wake to settle",
    parkedFailed(state, executionId)
  );
  assert.equal(count("body"), 1);
  await first.close();

  const second = await boot(FragileLive, { state });
  assert.deepEqual(await second.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  assert.equal(count("body"), 1);

  // Fixed; a resume replays from the journal: the activity is read back, the approval is there.
  fault.on = false;
  await second.run(Fragile.resume(executionId));
  assert.equal(
    await second.run(Fragile.execute({ id: "s1" })),
    "approved by ada"
  );
  assert.equal(count("body"), 2);
  assert.equal(count("prepare"), 1);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await second.close();
});

// An activity that fails under SuspendOnFailure is not recorded (as in Effect's in-memory engine):
// the run parks before the record, so a resume runs the activity again.
const refusing = { on: true };
const Refusing = Workflow.make("Refusing", {
  error: Broken,
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
}).annotate(Workflow.SuspendOnFailure, true);

const RefusingLive = Refusing.toLayer(() =>
  Activity.make({
    error: Broken,
    execute: bump("refuse").pipe(
      Effect.andThen(refusing.on ? Effect.fail(new Broken()) : Effect.void)
    ),
    name: "refuse",
  })
);

await test("SuspendOnFailure: an activity's failure is not recorded, and resume runs the activity again", async () => {
  ran.clear();
  refusing.on = true;
  const state = memoryState();
  const worker = await boot(RefusingLive, { state });
  const executionId = await worker.run(
    Refusing.execute({ id: "s2" }, { discard: true })
  );
  await until("the failed run to park", parkedFailed(state, executionId));
  assert.equal(count("refuse"), 1);
  assert.deepEqual(keysIn(state, execution(executionId)), ["exec"]);

  refusing.on = false;
  await worker.run(Refusing.resume(executionId));
  await worker.run(Refusing.execute({ id: "s2" }));
  assert.equal(count("refuse"), 2);
  assert.deepEqual(keysIn(state, execution(executionId)).toSorted(), [
    "act/refuse/1",
    "exec",
  ]);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await worker.close();
});
