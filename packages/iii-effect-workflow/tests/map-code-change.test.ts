// A workflow's code changed while an execution waits: nothing pins a run to the code it started
// on. The next process registers new code under the same name, and the replay runs that code
// against the journal, matched by step name.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { memoryState } from "iii-effect";

import {
  attention,
  boot,
  bump,
  count,
  execution,
  keysIn,
  ran,
  until,
} from "./harness.ts";
import { Approval } from "./workflows.ts";

// One workflow name, two versions of its code.
const Versioned = Workflow.make("Versioned", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});

const V1 = Versioned.toLayer(() =>
  Effect.gen(function* v1() {
    yield* Activity.make({ execute: bump("charge"), name: "charge" });
    return `v1, approved by ${yield* DurableDeferred.await(Approval)}`;
  })
);

// A step added before the others, and `charge` renamed.
const V2 = Versioned.toLayer(() =>
  Effect.gen(function* v2() {
    yield* Activity.make({ execute: bump("check"), name: "check" });
    yield* Activity.make({ execute: bump("charge"), name: "charge-card" });
    return `v2, approved by ${yield* DurableDeferred.await(Approval)}`;
  })
);

await test("a waiting run replays on whatever code is registered under its name now", async () => {
  ran.clear();
  const state = memoryState();
  const first = await boot(V1, { state });
  const executionId = await first.run(
    Versioned.execute({ id: "v" }, { discard: true })
  );
  await until(
    "the run to park on its approval",
    () =>
      count("charge") === 1 &&
      keysIn(state, attention).length === 0 &&
      keysIn(state, execution(executionId)).includes("act/charge/1")
  );
  await first.close();

  const second = await boot(V2, { state });
  const token = DurableDeferred.tokenFromExecutionId(Approval, {
    executionId,
    workflow: Versioned,
  });
  await second.run(DurableDeferred.succeed(Approval, { token, value: "ada" }));
  // The new step ran, the renamed one ran again under its new name, and v2's result was recorded.
  assert.equal(
    await second.run(Versioned.execute({ id: "v" })),
    "v2, approved by ada"
  );
  assert.equal(count("check"), 1);
  assert.equal(count("charge"), 2);
  assert.deepEqual(keysIn(state, execution(executionId)).toSorted(), [
    "act/charge-card/1",
    "act/charge/1",
    "act/check/1",
    "def/approval",
    "exec",
  ]);
  await second.close();
});
