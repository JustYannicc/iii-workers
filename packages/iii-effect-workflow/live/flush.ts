// Live proof of the `flush` option: complete a workflow's deferred, then SIGKILL the engine's
// state worker and the workflow worker at once, with flush off and then on, and see whether the
// completion survived. Kills a worker of the engine and leaves a private state namespace claimed
// for good, so it runs only where III_LIVE_RESTARTABLE equals III_URL and with
// III_LIVE_ALLOW_RESIDUE=1.
//   III_URL=<engine url> III_LIVE_RESTARTABLE=<engine url> III_LIVE_ALLOW_RESIDUE=1 OTEL_ENABLED=false node live/flush.ts
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Schema } from "effect";
import { defineFunction } from "iii-effect";
import { stateGet } from "iii-effect/state";

import { scopes } from "../src/index.ts";
import {
  clearJournal,
  connect,
  poll,
  spawnWorker,
  stopWorker,
} from "./driver.ts";
import { orderFunctions } from "./order-contracts.ts";

const url = process.env.III_URL;
if (
  url === undefined ||
  process.env.III_LIVE_RESTARTABLE !== url ||
  process.env.III_LIVE_ALLOW_RESIDUE !== "1"
) {
  console.error(
    "refusing: this kills the engine's state worker and claims a namespace for good; set III_LIVE_RESTARTABLE to III_URL and III_LIVE_ALLOW_RESIDUE=1"
  );
  process.exit(2);
}

const name = "signalbox-live-workflow-flush";
const functions = orderFunctions(name);
const { attention, execution } = scopes({ worker: name });
const logFile = path.join(tmpdir(), `${name}-${process.pid}.log`);
const started = Date.now();
const say = (line: string) => {
  console.log(`[+${((Date.now() - started) / 1000).toFixed(3)}s] ${line}`);
};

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
const countsFile = path.join(tmpdir(), `${name}.counts`);

const startWorker = async (flush: boolean) => {
  const child = spawnWorker(logFile, {
    WORKFLOW_COUNTS: countsFile,
    WORKFLOW_FLUSH: flush ? "1" : "0",
    WORKFLOW_WORKER: name,
  });
  await poll(
    async () => await invoke(functions.status, { executionId: "probe" }),
    30_000
  );
  return child;
};

const statePid = async () => {
  const { processes } = await invoke(composePs, {});
  return processes.find((entry) => entry.name === "state")?.pid;
};

const prove = async (flush: boolean) => {
  const id = `flush-${flush ? "on" : "off"}-${process.pid}`;
  say(
    `flush ${flush ? "on" : "off"}: start ${id}, which parks on its approval`
  );
  let worker = await startWorker(flush);
  const { executionId } = await invoke(functions.start, {
    coolOffSeconds: 0,
    id,
    shipSeconds: 0,
  });
  await poll(async () => {
    const status = await invoke(functions.status, { executionId });
    return status.state === "suspended" ? status : undefined;
  }, 10_000);
  say(
    "parked; waiting 6 s so the state worker's periodic save has everything so far"
  );
  await sleep(6000);
  const pid = await statePid();
  await invoke(functions.approve, { by: "driver", executionId });
  process.kill(pid ?? 0, "SIGKILL");
  await stopWorker(worker, "SIGKILL");
  say(
    `approve answered; SIGKILLed the state worker (pid ${pid}) and the workflow worker right after`
  );
  const back = await poll(async () => {
    const next = await statePid();
    return next !== undefined && next !== pid
      ? await invoke(stateGet, { key: "probe", scope: attention }).then(
          () => next
        )
      : undefined;
  }, 30_000);
  say(`state worker back as pid ${back}`);
  worker = await startWorker(flush);
  await sleep(5000);
  const recorded = await invoke(stateGet, {
    key: "def/approval",
    scope: execution(executionId),
  });
  const status = await invoke(functions.status, { executionId });
  say(
    `after restart: approval recorded ${recorded === null ? "no" : "yes"}, workflow ${status.state}${status.result === undefined ? "" : ` (${status.result})`}`
  );
  await stopWorker(worker, "SIGTERM");
  return recorded !== null && status.state === "complete";
};

let survived = false;
try {
  // Without flush the completion may or may not survive; that is what it shows, not a check.
  await prove(false);
  // Compose stops restarting a worker after five quick crashes; keep the kills apart.
  await sleep(10_000);
  survived = await prove(true);
} finally {
  const removed = await clearJournal(driver, name);
  rmSync(countsFile, { force: true });
  say(
    `removed ${removed.keys} keys from ${removed.scopes} scopes, ${removed.left.length} left; the private scope workflow.${name}.flush stays claimed; worker output in ${logFile}`
  );
  await driver.close();
  say(
    survived
      ? "ok   with flush the completion survived"
      : "FAIL with flush the completion was lost"
  );
  process.exit(survived ? 0 : 1);
}
