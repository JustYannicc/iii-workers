// Live proof of the iii workflow engine on the engine in III_URL. Starts live/order-worker.ts as
// a child process, kills it with SIGKILL during a durable sleep and mid-activity, completes the
// workflow's deferred with a function call, and checks how often each activity ran.
//   III_URL=<engine url> OTEL_ENABLED=false node live/order.ts      (III_LIVE_KEEP_LOG=1 keeps the worker output)
// With --restart-engine it also stops and starts the engine while a run sleeps. That needs
// III_LIVE_RESTARTABLE set to the same URL as III_URL, and III_LIVE_ENGINE_DOWN and
// III_LIVE_ENGINE_UP set to shell commands that stop and start that engine.
// The worker runs with flush off: flush claims a state namespace iii cannot release. With
// III_LIVE_ALLOW_RESIDUE=1 it runs with the default (flush on), under one fixed worker name.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Schema } from "effect";
import { stateGet } from "iii-effect/state";

import { localEngineEnvironment } from "../../../scripts/engine-start.ts";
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
const restartEngine = process.argv.includes("--restart-engine");
const down = process.env.III_LIVE_ENGINE_DOWN;
const up = process.env.III_LIVE_ENGINE_UP;
if (
  restartEngine &&
  (url === undefined ||
    process.env.III_LIVE_RESTARTABLE !== url ||
    down === undefined ||
    up === undefined)
) {
  console.error(
    "refusing --restart-engine: III_LIVE_RESTARTABLE must equal III_URL, and III_LIVE_ENGINE_DOWN and III_LIVE_ENGINE_UP must be set"
  );
  process.exit(2);
}

const flush = process.env.III_LIVE_ALLOW_RESIDUE === "1";
const name = flush
  ? "signalbox-live-workflow-flush"
  : `signalbox-live-workflow-${process.pid}`;
const countsFile = path.join(tmpdir(), `${name}.counts`);
const logFile = path.join(tmpdir(), `${name}.log`);
const functions = orderFunctions(name);
const { attention, execution } = scopes({ worker: name });
const started = Date.now();
const failed: string[] = [];

const stamp = (at = Date.now()) => `+${((at - started) / 1000).toFixed(3)}s`;
const say = (line: string) => {
  console.log(`[${stamp()}] ${line}`);
};
const check = (what: string, ok: boolean, detail = "") => {
  say(`${ok ? "ok  " : "FAIL"} ${what}${detail === "" ? "" : `: ${detail}`}`);
  if (!ok) {
    failed.push(what);
  }
};

const driver = await connect(`${name}-driver`, url);
const { invoke } = driver;

const RanStep = Schema.Struct({
  at: Schema.Int,
  id: Schema.String,
  pid: Schema.Int,
  step: Schema.String,
});
const ranSteps = (): (typeof RanStep.Type)[] => {
  try {
    return readFileSync(countsFile, "utf-8")
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => Schema.decodeUnknownSync(RanStep)(JSON.parse(line)));
  } catch {
    return [];
  }
};
const runsOf = (id: string, step: string) =>
  ranSteps().filter((entry) => entry.id === id && entry.step === step);

let worker: ChildProcess | undefined;
const startWorker = async () => {
  worker = spawnWorker(logFile, {
    WORKFLOW_COUNTS: countsFile,
    WORKFLOW_FLUSH: flush ? "1" : "0",
    WORKFLOW_WORKER: name,
  });
  const ready = await poll(
    async () => await invoke(functions.status, { executionId: "probe" }),
    30_000
  );
  say(
    `worker started (pid ${worker.pid})${ready === undefined ? " but did not answer" : ""}`
  );
};
const killWorker = async (signal: NodeJS.Signals) => {
  if (worker !== undefined) {
    await stopWorker(worker, signal);
    say(`worker ${worker.pid} stopped with ${signal}`);
  }
};

const clockDeadline = async (executionId: string) =>
  await poll(async () => {
    const row = await invoke(stateGet, {
      key: `clock/${executionId}/cool-off`,
      scope: attention,
    });
    return typeof row === "object" && row !== null && "wakeUp" in row
      ? Number(row.wakeUp)
      : undefined;
  }, 10_000);

const statusOf = async (executionId: string, state: string, ms: number) =>
  await poll(async () => {
    const status = await invoke(functions.status, { executionId });
    return status.state === state ? status : undefined;
  }, ms);

const cleanUp = async () => {
  await killWorker("SIGTERM");
  const removed = await clearJournal(driver, name);
  check(
    `removed ${removed.keys} keys from ${removed.scopes} scopes (${attention} and ${execution("<id>")}); none left`,
    removed.left.length === 0,
    removed.left.join(", ")
  );
  rmSync(countsFile, { force: true });
};

const proveOrder = async () => {
  const a = { coolOffSeconds: 4, id: `a-${process.pid}`, shipSeconds: 3 };
  say(
    flush
      ? "flush on (the default); this leaves a state namespace claim for this worker name"
      : "flush off; III_LIVE_ALLOW_RESIDUE=1 runs it with flush on, which leaves a state namespace claim"
  );
  await startWorker();

  say(
    "1. start A through a function call; kill -9 the worker during the 4 s sleep"
  );
  const { executionId } = await invoke(functions.start, a);
  const wakeUp = await clockDeadline(executionId);
  check(
    "A charged once and scheduled its clock",
    wakeUp !== undefined && runsOf(a.id, "charge").length === 1
  );
  say(`clock due at ${stamp(wakeUp)}`);
  await sleep(1500);
  await killWorker("SIGKILL");
  await sleep(Math.max(0, (wakeUp ?? Date.now()) - Date.now()) + 1500);
  const back = Date.now();
  await startWorker();
  const shipped = await poll(() => runsOf(a.id, "ship-start")[0], 15_000);
  const late = shipped === undefined ? Number.NaN : shipped.at - (wakeUp ?? 0);
  check(
    "the clock fired after the worker came back, late only by the downtime",
    shipped !== undefined &&
      shipped.at >= back &&
      late < back - (wakeUp ?? 0) + 3000,
    `due ${stamp(wakeUp)}, worker back ${stamp(back)}, ship started ${stamp(shipped?.at)} (${late} ms after the deadline)`
  );

  say("2. kill -9 the worker 1 s into the 3 s ship activity");
  await sleep(1000);
  await killWorker("SIGKILL");
  await startWorker();
  const done = await poll(() => runsOf(a.id, "ship-done")[0], 20_000);
  check(
    "ship ran again and finished after the restart",
    done !== undefined && runsOf(a.id, "ship-start").length === 2
  );
  check("charge did not run again", runsOf(a.id, "charge").length === 1);
  const parked = await statusOf(executionId, "suspended", 10_000);
  check("A parked on its approval", parked !== undefined);

  say("3. approve A with a plain function call through the engine");
  await invoke(functions.approve, { by: "driver", executionId });
  const complete = await statusOf(executionId, "complete", 15_000);
  check(
    "A completed; poll returns its result",
    complete?.result === `${a.id}: charged 42, shipped, approved by driver`,
    complete?.result
  );

  say("4. start A again with the same payload");
  const again = await invoke(functions.start, a);
  await sleep(2000);
  check(
    "same execution, nothing ran",
    again.executionId === executionId &&
      runsOf(a.id, "charge").length === 1 &&
      runsOf(a.id, "ship-start").length === 2
  );
  return a.id;
};

const proveEngineRestart = async () => {
  const b = { coolOffSeconds: 8, id: `b-${process.pid}`, shipSeconds: 1 };
  say(
    "5. start B, stop the engine while B sleeps 8 s, start it again after B's deadline"
  );
  const { executionId } = await invoke(functions.start, b);
  const wakeUp = await clockDeadline(executionId);
  say(`B's clock due at ${stamp(wakeUp)}`);
  // The engine commands must not see III_URL: `iii compose` would connect to that engine
  // instead of starting one.
  const engineEnv = localEngineEnvironment(
    Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("III_"))
    )
  );
  execFileSync("sh", ["-c", down ?? "false"], {
    env: engineEnv,
    stdio: "inherit",
  });
  say("engine stopped; it stays down until 2 s past B's deadline");
  await sleep(Math.max(3000, (wakeUp ?? 0) - Date.now() + 2000));
  spawn("sh", ["-c", up ?? "false"], {
    detached: true,
    env: engineEnv,
    stdio: "ignore",
  }).unref();
  say("engine starting");
  const answered = await poll(
    async () => await invoke(functions.status, { executionId }),
    90_000
  );
  say(
    `engine answers again; the worker reconnected by itself: ${answered !== undefined}`
  );
  const done = await poll(() => runsOf(b.id, "ship-done")[0], 90_000);
  check(
    "B's clock fired and B shipped after the engine restart",
    done !== undefined,
    `ship done ${stamp(done?.at)}, ${done === undefined ? "" : done.at - (wakeUp ?? 0)} ms after the deadline`
  );
  await statusOf(executionId, "suspended", 10_000);
  await invoke(functions.approve, { by: "driver", executionId });
  const complete = await statusOf(executionId, "complete", 15_000);
  check("B completed", complete !== undefined, complete?.result);
  return b.id;
};

try {
  const ids = [await proveOrder()];
  if (restartEngine) {
    ids.push(await proveEngineRestart());
  }
  say("6. activity runs, predicted and actual");
  const predicted: Record<string, number> = {
    charge: 1,
    "ship-done": 1,
    "ship-start": 2,
  };
  for (const id of ids) {
    for (const [step, times] of Object.entries(predicted)) {
      const expected = id.startsWith("b-") && step === "ship-start" ? 1 : times;
      const actual = runsOf(id, step).length;
      check(
        `${id} ${step}: predicted ${expected}, ran ${actual}`,
        actual === expected
      );
    }
  }
} catch (error) {
  failed.push(String(error));
  say(`FAIL ${String(error)}`);
} finally {
  await cleanUp().catch((error: unknown) => {
    failed.push(`clean up: ${String(error)}`);
  });
  await driver.close();
  say(
    failed.length === 0
      ? "all checks passed"
      : `${failed.length} failed; worker output in ${logFile}`
  );
  if (failed.length === 0 && process.env.III_LIVE_KEEP_LOG === undefined) {
    rmSync(logFile, { force: true });
  } else {
    say(`worker output kept in ${logFile}`);
  }
  process.exit(failed.length === 0 ? 0 : 1);
}
