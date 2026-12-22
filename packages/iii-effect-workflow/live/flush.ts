// On a scratch engine with cron, park an order in the old public journal. Approve it
// with flush on, kill state before the next periodic save and read back the approval.
// III_LIVE_RESTARTABLE=$III_URL III_LIVE_ALLOW_RESIDUE=1 OTEL_ENABLED=false node live/flush.ts
// Pass --scoped on state 0.24.2 to require an unsaved control. 0.23.5 saves it too.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import { stateGet, stateSet, stateTake } from "iii-effect/state";

import { refusal, repoRoot } from "../../../scripts/scratch-engine.ts";
import { connect, poll, spawnWorker, stopWorker } from "./driver.ts";
import { orderFunctions } from "./order-contracts.ts";

const url = process.env.III_URL;
if (
  url === undefined ||
  process.env.III_LIVE_RESTARTABLE !== url ||
  process.env.III_LIVE_ALLOW_RESIDUE !== "1" ||
  refusal(url, repoRoot, {}) !== undefined
) {
  console.error(
    "refusing: this kills the scratch engine's state worker and leaves a journal behind. Set III_LIVE_RESTARTABLE to its III_URL and III_LIVE_ALLOW_RESIDUE=1"
  );
  process.exit(2);
}

const name = `workflow-flush-${process.pid}`;
const functions = orderFunctions(name);
const logFile = path.join(tmpdir(), `${name}.log`);
const countsFile = path.join(tmpdir(), `${name}.counts`);
const control = { key: "unsaved", scope: `${name}.control` };

const composePs = defineFunction({
  description: "The processes compose runs.",
  id: "compose::ps",
  input: Schema.Struct({}),
  output: Schema.Struct({
    processes: Schema.Array(
      Schema.Struct({
        name: Schema.optionalKey(Schema.String),
        pid: Schema.Int,
      })
    ),
  }),
});

const driver = await connect(`${name}-driver`, url);
const { invoke } = driver;

const statePid = async () => {
  const { processes } = await invoke(composePs, {});
  return processes.find((entry) => entry.name === "state")?.pid;
};

const startWorker = async (flush: boolean) => {
  const child = spawnWorker(logFile, {
    WORKFLOW_COUNTS: countsFile,
    WORKFLOW_FLUSH: flush ? "1" : "0",
    WORKFLOW_WORKER: name,
  });
  const ready = await poll(
    async () => await invoke(functions.status, { executionId: "probe" }),
    30_000
  );
  assert.ok(ready, `order worker did not start, see ${logFile}`);
  return child;
};

const prove = async () => {
  const id = name;
  const legacy = await startWorker(false);
  const { executionId } = await invoke(functions.start, {
    coolOffSeconds: 0,
    id,
    shipSeconds: 0,
  });
  const status = async () => await invoke(functions.status, { executionId });
  const parked = await poll(async () => {
    const current = await status();
    return current.state === "suspended" ? true : undefined;
  }, 10_000);
  assert.ok(parked, "the public journal never parked");
  await stopWorker(legacy, "SIGTERM");

  const worker = await startWorker(true);
  const recovered = await status();
  assert.equal(recovered.state, "suspended");
  const pid = await statePid();
  assert.ok(pid !== undefined && pid > 1, "no state process to kill");
  await invoke(stateSet, { ...control, value: true });
  await invoke(functions.approve, { by: "driver", executionId });
  process.kill(pid, "SIGKILL");
  await stopWorker(worker, "SIGKILL");
  console.log(
    `approval acknowledged, killed state pid ${pid} and the workflow worker`
  );

  const back = await poll(async () => {
    const next = await statePid();
    if (next === undefined || next === pid) {
      return;
    }
    return { control: await invoke(stateGet, control), pid: next };
  }, 30_000);
  assert.ok(back, "state did not restart");
  console.log(
    `state pid ${back.pid}, unrelated write survived: ${back.control === true}`
  );
  if (process.argv.includes("--scoped")) {
    assert.equal(back.control, null, "periodic save covered the test window");
  }

  const restarted = await startWorker(true);
  const recorded = await invoke(functions.journal, { executionId });
  assert.ok(recorded.approved, "lost the acknowledged approval");
  const completed = await poll(async () => {
    const current = await status();
    return current.state === "complete" ? current : undefined;
  }, 15_000);
  assert.equal(
    completed?.result,
    `${id}: charged 42, shipped, approved by driver`
  );
  await stopWorker(restarted, "SIGTERM");
  console.log("read back the approval and the completed order");
};

try {
  await prove();
  rmSync(logFile, { force: true });
} finally {
  rmSync(countsFile, { force: true });
  await invoke(stateTake, control);
  await driver.close();
}
