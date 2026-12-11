// Activity.retry, Activity.CurrentAttempt and Activity.idempotencyKey on this engine: each attempt
// is a record of its own, a durable retry schedule waits on a clock the next process's sweep
// fires, and a step's key is the same in every replay and every process.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Effect, Schedule, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Activity, DurableDeferred, Workflow } from "effect/workflow";
import { memoryState } from "iii-effect";
import type { MemoryState } from "iii-effect";

import {
  attention,
  boot,
  execution,
  keysIn,
  recordAt,
  until,
} from "./harness.ts";
import { field } from "./lost.ts";
import { Approval } from "./workflows.ts";

const Id = { id: Schema.String };

/** Complete `workflow`'s approval for `id` from outside, as a function of the worker would. */
const approve = (workflow: Workflow.Any, id: string, value: string) =>
  Effect.gen(function* approveRun() {
    const executionId = yield* workflow.executionId({ id });
    const token = DurableDeferred.tokenFromExecutionId(Approval, {
      executionId,
      workflow,
    });
    yield* DurableDeferred.succeed(Approval, { token, value });
  });

/** Parked with nothing pending: the run settled and waits on its approval or a clock. */
const parked =
  (state: MemoryState, executionId: string, rows: string[]) => () =>
    recordAt(state, execution(executionId), "exec") !== undefined &&
    field(recordAt(state, execution(executionId), "exec"), "result") !==
      undefined &&
    keysIn(state, attention).toSorted().join(",") === rows.toSorted().join(",");

// Fails until its third attempt, then answers the attempt it ran as.
const attempts: number[] = [];
const Flaky = Workflow.make("Flaky", {
  error: Schema.String,
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.String,
});
const FlakyLive = Flaky.toLayer(() =>
  Effect.gen(function* flaky() {
    const value = yield* Activity.make({
      error: Schema.String,
      execute: Effect.gen(function* attempt() {
        const current = yield* Activity.CurrentAttempt;
        attempts.push(current);
        if (current < 3) {
          return yield* Effect.fail(`attempt ${current} failed`);
        }
        return current;
      }),
      name: "flaky",
      success: Schema.Int,
    }).pipe(Activity.retry({ times: 3 }));
    const approver = yield* DurableDeferred.await(Approval);
    return `attempt ${value}, approved by ${approver}`;
  })
);

await test("Activity.retry records each attempt under its own number, and a new process reads them back", async () => {
  attempts.length = 0;
  const state = memoryState();
  const first = await boot(FlakyLive, { state });
  const executionId = await first.run(
    Flaky.execute({ id: "r1" }, { discard: true })
  );
  await until(
    "the run to park on its approval",
    parked(state, executionId, [])
  );
  assert.deepEqual(attempts, [1, 2, 3]);
  const scope = execution(executionId);
  assert.deepEqual(keysIn(state, scope).toSorted(), [
    "act/flaky/1",
    "act/flaky/2",
    "act/flaky/3",
    "exec",
  ]);
  // The failed attempts are recorded as failures, so a replay retries through them.
  assert.equal(
    field(field(recordAt(state, scope, "act/flaky/1"), "exit"), "_tag"),
    "Failure"
  );
  await first.close();

  const second = await boot(FlakyLive, { state });
  await second.run(approve(Flaky, "r1", "ada"));
  const result = await second.run(Flaky.execute({ id: "r1" }));
  assert.equal(result, "attempt 3, approved by ada");
  // The replay in the second process read all three attempts and ran none of them.
  assert.deepEqual(attempts, [1, 2, 3]);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await second.close();
});

// Fails its first attempt; the durable schedule waits an hour before the second.
const waited: number[] = [];
const Patient = Workflow.make("Patient", {
  error: Schema.String,
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.Int,
});
const PatientLive = Patient.toLayer(() =>
  Activity.make({
    error: Schema.String,
    execute: Effect.gen(function* attempt() {
      const current = yield* Activity.CurrentAttempt;
      waited.push(current);
      return current === 1 ? yield* Effect.fail("not yet") : current;
    }),
    name: "patient",
    success: Schema.Int,
  }).pipe(Activity.retry({ schedule: Schedule.spaced("1 hour"), times: 2 }))
);

await test("Activity.retry with a schedule waits on a durable clock that the next process's sweep fires", async () => {
  waited.length = 0;
  const state = memoryState();
  const first = await boot(PatientLive, { state });
  const executionId = await first.run(
    Patient.execute({ id: "r2" }, { discard: true })
  );
  const clock = `clock/${executionId}/Activity.retry/patient/1`;
  await until(
    "the run to park on its retry clock",
    parked(state, executionId, [clock])
  );
  assert.deepEqual(waited, [1]);
  // The attempt, the time it failed at (an activity of its own) and nothing for the second yet.
  assert.deepEqual(keysIn(state, execution(executionId)).toSorted(), [
    "act/Activity.retry/patient/1/1",
    "act/patient/1",
    "exec",
  ]);
  const wakeUp = Number(field(recordAt(state, attention, clock), "wakeUp"));
  const failedAt = Number(
    field(
      field(
        recordAt(
          state,
          execution(executionId),
          "act/Activity.retry/patient/1/1"
        ),
        "exit"
      ),
      "value"
    )
  );
  // The deadline is an hour after the failure, read when the clock was scheduled just after it.
  assert.ok(wakeUp - failedAt >= 3_600_000 && wakeUp - failedAt < 3_605_000);
  await first.close();

  const second = await boot(PatientLive, { state, testClock: true });
  await second.run(TestClock.setTime(wakeUp));
  assert.deepEqual(await second.sweep(), {
    clocks: 1,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  await until("the second attempt to run", () => waited.length === 2);
  assert.equal(await second.run(Patient.execute({ id: "r2" })), 2);
  assert.deepEqual(waited, [1, 2]);
  assert.ok(
    keysIn(state, execution(executionId)).includes(
      "def/DurableClock/Activity.retry/patient/1"
    )
  );
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await second.close();
});

// Effect's key: the first 32 hex digits of SHA-256 over `<execution id>-<name>`.
const expectedKey = (executionId: string, name: string) =>
  createHash("sha256")
    .update(`${executionId}-${name}`)
    .digest("hex")
    .slice(0, 32);

const keysSeen: { body: string[]; attempt: string[] } = {
  attempt: [],
  body: [],
};
const Keyed = Workflow.make("Keyed", {
  error: Schema.String,
  idempotencyKey: ({ id }) => id,
  payload: Id,
  success: Schema.Array(Schema.String),
});
const KeyedLive = Keyed.toLayer(() =>
  Effect.gen(function* keyed() {
    const charge = yield* Activity.idempotencyKey("charge");
    const refund = yield* Activity.idempotencyKey("refund");
    keysSeen.body.push(charge);
    yield* Activity.make({
      error: Schema.String,
      execute: Effect.gen(function* attempt() {
        const key = yield* Activity.idempotencyKey("charge", {
          includeAttempt: true,
        });
        keysSeen.attempt.push(key);
        return keysSeen.attempt.length === 1
          ? yield* Effect.fail("first attempt fails")
          : undefined;
      }),
      name: "charge",
    }).pipe(Activity.retry({ times: 1 }));
    yield* DurableDeferred.await(Approval);
    return [charge, refund];
  })
);

await test("Activity.idempotencyKey is the same in every replay and process, per step and per attempt", async () => {
  keysSeen.body.length = 0;
  keysSeen.attempt.length = 0;
  const state = memoryState();
  const first = await boot(KeyedLive, { state });
  const executionId = await first.run(
    Keyed.execute({ id: "k1" }, { discard: true })
  );
  await until("the run to park", parked(state, executionId, []));
  await first.close();
  const second = await boot(KeyedLive, { state });
  await second.run(approve(Keyed, "k1", "ada"));
  const [charge, refund] = await second.run(Keyed.execute({ id: "k1" }));
  const other = await second.run(
    Keyed.execute({ id: "k2" }, { discard: true })
  );
  await until("the other run to park", parked(state, other, []));
  await second.close();

  assert.equal(charge, expectedKey(executionId, "charge"));
  assert.equal(refund, expectedKey(executionId, "refund"));
  // k1 ran in both processes and saw one key; k2 has its own.
  assert.ok(keysSeen.body.filter((key) => key === charge).length >= 2);
  assert.deepEqual(
    new Set(keysSeen.body),
    new Set([charge, expectedKey(other, "charge")])
  );
  // `includeAttempt` gives each attempt its own key; the replay read both attempts back.
  assert.deepEqual(keysSeen.attempt.slice(0, 2), [
    expectedKey(executionId, "1-charge"),
    expectedKey(executionId, "2-charge"),
  ]);
});
