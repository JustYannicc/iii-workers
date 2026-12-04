// A journal write that never succeeds: each run it cuts short is counted on the run row, and at
// the limit the row is stuck and the sweep leaves it alone until an explicit resume.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { Activity, Workflow } from "effect/workflow";
import { memoryState } from "iii-effect";

import {
  attention,
  boot,
  bump,
  count,
  keysIn,
  ran,
  recordAt,
  stateWith,
  until,
} from "./harness.ts";

const Poisoned = Workflow.make("Poisoned", {
  idempotencyKey: ({ id }) => id,
  payload: { id: Schema.String },
  success: Schema.String,
});
const PoisonedLive = Poisoned.toLayer(() =>
  Effect.gen(function* poisoned() {
    yield* Activity.make({ execute: bump("step"), name: "step" });
    return "done";
  })
);

await test("a run the journal keeps cutting short is stuck after the limit; resume clears it", async () => {
  ran.clear();
  const real = memoryState();
  const fault = { on: true };
  // Only the activity's record fails, as a value the state worker refuses would.
  const state = stateWith(
    real,
    (seen) =>
      !(fault.on && seen.fn === "compare-and-set" && seen.key === "act/step/1")
  );
  const worker = await boot(PoisonedLive, {
    engine: { retryJournalFor: "10 millis", stuckAfter: 3, sweep: false },
    state,
  });
  const id = await worker.run(
    Poisoned.execute({ id: "p1" }, { discard: true })
  );
  const row = () => recordAt(real, attention, `run/${id}`);
  const failures = (n: number) => () =>
    JSON.stringify(row()).includes(`"failures":${n}`);

  await until("the first failed run to be counted", failures(1));
  for (const n of [2, 3]) {
    // oxlint-disable-next-line no-await-in-loop -- each sweep replays the previous failure
    const swept = await worker.sweep();
    assert.equal(swept.runs, 1);
    // oxlint-disable-next-line no-await-in-loop -- the run settles before the next sweep
    await until(`failed run ${n} to be counted`, failures(n));
  }
  assert.deepEqual(row(), {
    error: "function_not_found",
    failures: 3,
    id,
    kind: "run",
    mode: "automatic",
    stuck: true,
    workflow: "Poisoned",
  });
  assert.deepEqual(await worker.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 1,
  });
  assert.equal(count("step"), 3);

  fault.on = false;
  await worker.run(Poisoned.resume(id));
  assert.equal(await worker.run(Poisoned.execute({ id: "p1" })), "done");
  assert.equal(count("step"), 4);
  await until("the row to go", () => keysIn(real, attention).length === 0);
  await worker.close();
});

await test("a run that records its result leaves no count behind", async () => {
  ran.clear();
  const real = memoryState();
  const fault = { on: true };
  const state = stateWith(
    real,
    (seen) =>
      !(fault.on && seen.fn === "compare-and-set" && seen.key === "act/step/1")
  );
  const worker = await boot(PoisonedLive, {
    engine: { retryJournalFor: "10 millis", stuckAfter: 3, sweep: false },
    state,
  });
  const id = await worker.run(
    Poisoned.execute({ id: "p2" }, { discard: true })
  );
  await until("the failed run to be counted", () =>
    JSON.stringify(recordAt(real, attention, `run/${id}`)).includes(
      '"failures":1'
    )
  );
  fault.on = false;
  const swept = await worker.sweep();
  assert.equal(swept.runs, 1);
  assert.equal(await worker.run(Poisoned.execute({ id: "p2" })), "done");
  await until("the row to go", () => keysIn(real, attention).length === 0);
  await worker.close();
});
