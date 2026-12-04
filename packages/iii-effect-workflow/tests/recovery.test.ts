// A process that dies: what it left in the journal is what the next process's first sweep
// resumes. Closing a built worker's scope plays the death; a second build over the same store
// plays the restart.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { memoryState } from "iii-effect";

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

await test("a clock that fell due while no process ran fires on the sweep", async () => {
  ran.clear();
  const state = memoryState();
  const first = await boot(SleeperLive, { state });
  const executionId = await first.run(
    Sleeper.execute({ id: "s1" }, { discard: true })
  );
  await until("the clock row", () =>
    keysIn(state, attention).includes(`clock/${executionId}/nap`)
  );
  await first.close();
  await sleep(300);

  const second = await boot(SleeperLive, { state });
  assert.equal(count("after nap"), 0);
  const swept = await second.sweep();
  assert.equal(swept.clocks, 1);
  await until("the workflow to finish", () => count("after nap") === 1);
  await until("its rows to go", () => keysIn(state, attention).length === 0);
  await second.close();
});

await test("a clock not yet due when the process restarts is armed by the sweep", async () => {
  ran.clear();
  const state = memoryState();
  const first = await boot(SleeperLive, { state });
  const executionId = await first.run(
    Sleeper.execute({ id: "s2" }, { discard: true })
  );
  await until("the clock row", () =>
    keysIn(state, attention).includes(`clock/${executionId}/nap`)
  );
  await first.close();

  const second = await boot(SleeperLive, { state });
  assert.deepEqual(await second.sweep(), {
    clocks: 0,
    parents: 0,
    runs: 0,
    stuck: 0,
  });
  await until("the armed clock to fire", () => count("after nap") === 1);
  await second.close();
});
