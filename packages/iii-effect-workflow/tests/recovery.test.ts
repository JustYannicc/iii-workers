// A process that dies: what it left in the journal is what the next process's first sweep
// resumes. Closing a built worker's scope plays the death; a second build over the same store
// plays the restart.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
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
  until,
} from "./harness.ts";
import { field } from "./lost.ts";
import {
  Crash,
  CrashLive,
  Sleeper,
  SleeperLive,
  slowMode,
} from "./workflows.ts";

await test("a run cut mid-activity resumes on the next process's first sweep", async () => {
  ran.clear();
  const state = memoryState();
  slowMode.block = true;
  slowMode.started = Promise.withResolvers();
  const first = await boot(CrashLive, { state });
  const executionId = await first.run(
    Crash.execute({ id: "c1" }, { discard: true })
  );
  await slowMode.started.promise;
  await first.close();
  assert.equal(count("prepare"), 1);
  assert.equal(count("slow"), 1);
  // Nothing recorded for the cut activity, and the run row is still there.
  assert.equal(
    recordAt(state, execution(executionId), "act/slow/1"),
    undefined
  );
  assert.deepEqual(keysIn(state, attention), [`run/${executionId}`]);

  slowMode.block = false;
  const second = await boot(CrashLive, { state });
  // No recovery at build: only the sweep resumes.
  assert.equal(count("slow"), 1);
  assert.deepEqual(await second.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 1,
    stuck: 0,
  });
  assert.equal(await second.run(Crash.execute({ id: "c1" })), "done");
  assert.equal(count("prepare"), 1);
  assert.equal(count("slow"), 2);
  await until("no rows left", () => keysIn(state, attention).length === 0);
  await second.close();
});

// A nap no test waits out in real time: the second process runs on a test clock and sets it.
const HOUR = 3_600_000;

const clockKey = (executionId: string) => `clock/${executionId}/nap`;
const deadline = (state: MemoryState, executionId: string) => {
  const wakeUp = field(
    recordAt(state, attention, clockKey(executionId)),
    "wakeUp"
  );
  assert.equal(typeof wakeUp, "number");
  return Number(wakeUp);
};

/** A first process that started a one-hour nap and parked on it: only its clock row is left. */
const parkedOnNap = async (state: MemoryState, id: string) => {
  const first = await boot(SleeperLive, { state });
  const executionId = await first.run(
    Sleeper.execute({ id, nap: HOUR }, { discard: true })
  );
  await until(
    "the run to park on its nap",
    () =>
      keysIn(state, attention).length === 1 &&
      keysIn(state, attention).includes(clockKey(executionId)),
    () => keysIn(state, attention)
  );
  await first.close();
  return executionId;
};

await test("a clock that fell due while no process ran fires on the sweep", async () => {
  ran.clear();
  const state = memoryState();
  const executionId = await parkedOnNap(state, "s1");
  const wakeUp = deadline(state, executionId);

  const second = await boot(SleeperLive, { state, testClock: true });
  await second.run(TestClock.setTime(wakeUp));
  assert.equal(count("after nap"), 0);
  assert.deepEqual(await second.sweep(), {
    clocks: 1,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  await until("the workflow to finish", () => count("after nap") === 1);
  await until("its rows to go", () => keysIn(state, attention).length === 0);
  await second.close();
});

await test("a clock not yet due when the process restarts is armed by the sweep", async () => {
  ran.clear();
  const state = memoryState();
  const executionId = await parkedOnNap(state, "s2");
  const wakeUp = deadline(state, executionId);

  // The test clock starts at 0, an hour and more before the deadline.
  const second = await boot(SleeperLive, { state, testClock: true });
  assert.deepEqual(await second.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  assert.equal(count("after nap"), 0);
  await second.run(TestClock.setTime(wakeUp));
  await until("the armed clock to fire", () => count("after nap") === 1);
  await until("its rows to go", () => keysIn(state, attention).length === 0);
  assert.equal(count("after nap"), 1);
  await second.close();
});

await test("a process that dies between writing a clock and parking leaves a run the sweep replays; the clock keeps its deadline", async () => {
  ran.clear();
  const state = memoryState();
  const held = Promise.withResolvers<undefined>();
  // The run records its suspension after the clock row; that write never comes back.
  const first = await boot(SleeperLive, {
    intercept: (made, proceed) =>
      made.functionId === "state::compare-and-set" &&
      field(made.payload, "key") === "exec" &&
      field(made.payload, "expected") !== undefined
        ? Effect.sync(() => {
            held.resolve(undefined);
          }).pipe(Effect.andThen(Effect.never))
        : proceed,
    state,
  });
  const executionId = await first.run(
    Sleeper.execute({ id: "s3", nap: HOUR }, { discard: true })
  );
  await held.promise;
  await first.close();
  assert.deepEqual(keysIn(state, attention).toSorted(), [
    clockKey(executionId),
    `run/${executionId}`,
  ]);
  const wakeUp = deadline(state, executionId);

  const second = await boot(SleeperLive, { state, testClock: true });
  assert.deepEqual(await second.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 1,
    stuck: 0,
  });
  await until(
    "the replay to park",
    () => !keysIn(state, attention).includes(`run/${executionId}`),
    () => keysIn(state, attention)
  );
  // The replay wrote no clock of its own: the first deadline stands.
  assert.equal(deadline(state, executionId), wakeUp);
  assert.equal(count("after nap"), 0);
  await second.run(TestClock.setTime(wakeUp));
  await until("the clock to fire", () => count("after nap") === 1);
  await until("its rows to go", () => keysIn(state, attention).length === 0);
  assert.equal(count("after nap"), 1);
  await second.close();
});
