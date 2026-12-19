// Live proof of iii-effect-flow on the engine in III_URL: live/worker.ts as a child process
// starts a record and a set of three that wait for a time, then each make one keyed outside
// call, and the set reports once. With --restart-engine the engine is stopped and started while
// they wait. Checks that every call was made, none twice, and deletes every key the run wrote.
//   III_URL=<engine url> OTEL_ENABLED=false node live/restart.ts [--restart-engine]
// --restart-engine needs III_LIVE_RESTARTABLE set to the same URL as III_URL, and
// III_LIVE_ENGINE_DOWN and III_LIVE_ENGINE_UP set to shell commands that stop and start it.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { call, layer } from "iii-effect";
import type { FunctionSpec } from "iii-effect";
import { stateKeys, stateTake } from "iii-effect/state";

import { localEngineEnvironment } from "../../../scripts/engine-start.ts";
import { endsWithThisProcess } from "./children.ts";
import { flowId, liveFunctions } from "./contracts.ts";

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

// The engine's own commands run without III_URL: a compose project that finds it set starts no engine.
const { III_URL: _url, ...engineEnvWithoutUrl } = process.env;
const engineEnv = localEngineEnvironment(engineEnvWithoutUrl);

const worker = `flow-live-${process.pid}`;
const counts = path.join(tmpdir(), `${worker}.counts`);
const logFile = path.join(tmpdir(), `${worker}.log`);
const fns = liveFunctions(worker);
const base = `flow.${flowId(worker)}`;
const started = Date.now();
const failed: string[] = [];
const say = (line: string) => {
  console.log(`[+${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`);
};
const check = (what: string, ok: boolean, detail = "") => {
  say(`${ok ? "ok  " : "FAIL"} ${what}${detail === "" ? "" : `: ${detail}`}`);
  if (!ok) {
    failed.push(what);
  }
};

const scope = Effect.runSync(Scope.make());
const context = await Effect.runPromise(
  Layer.buildWithScope(
    layer({
      description: "Drives the flow live proof.",
      name: `${worker}-driver`,
      version: "0.0.0-live",
      ...(url === undefined ? {} : { url }),
    }),
    scope
  )
);
const invoke = async <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) =>
  await Effect.runPromise(
    call(spec, input, { timeout: "15 seconds" }).pipe(
      Effect.provideContext(context),
      Effect.orDie
    )
  );

const Line = Schema.Struct({ key: Schema.String, repeat: Schema.Boolean });
const lines = () => {
  try {
    return readFileSync(counts, "utf-8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => Schema.decodeUnknownSync(Line)(JSON.parse(line)));
  } catch {
    return [];
  }
};
const until = async (what: string, done: () => boolean, ms: number) => {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- polling is sequential by nature
    await sleep(100);
  }
  check(what, done());
};

/** A start the worker could not take yet: wait a little, and report nothing started. */
const notYet = async (): Promise<undefined> => {
  await sleep(250, undefined);
};

// Stopped with this script, on Ctrl-C or SIGTERM too: a signal skips the `finally` below.
const child: ChildProcess = endsWithThisProcess(
  spawn(process.execPath, [path.join(import.meta.dirname, "worker.ts")], {
    env: { ...process.env, FLOW_LIVE_COUNTS: counts, FLOW_LIVE_WORKER: worker },
    stdio: ["ignore", openSync(logFile, "a"), openSync(logFile, "a")],
  })
);
try {
  const deadline = Date.now() + 30_000;
  let first: { readonly started: number } | undefined;
  while (first === undefined && Date.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- waiting for the worker to register
    first = await invoke(fns.start, { run: "r1", waitMs: 12_000 }).catch(
      notYet
    );
  }
  check(
    "a record and a set of three started",
    first?.started === 4,
    JSON.stringify(first)
  );
  if (restartEngine) {
    await sleep(2000);
    say("stopping the engine");
    execFileSync("sh", ["-c", down ?? "false"], {
      env: engineEnv,
      stdio: "inherit",
    });
    await sleep(3000);
    say("starting the engine");
    execFileSync("sh", ["-c", up ?? "false"], {
      env: engineEnv,
      stdio: "inherit",
    });
  }
  await until(
    "every record made its call, and the set reported",
    () => new Set(lines().map((line) => line.key)).size === 5,
    120_000
  );
  const fresh = lines().filter((line) => !line.repeat);
  const keys = fresh.map((line) => line.key);
  check(
    "no call took effect twice",
    new Set(keys).size === keys.length,
    `${keys.length} calls, ${lines().length - keys.length} repeats refused by their key`
  );
} finally {
  child.kill("SIGTERM");
  await sleep(1500);
  child.kill("SIGKILL");
  let removed = 0;
  for (const scopeName of [
    base,
    `${base}.ended`,
    `${base}.sets`,
    `${base}.meta`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one scope at a time
    const { keys } = await invoke(stateKeys, { scope: scopeName }).catch(
      () => ({ keys: [] as string[] })
    );
    for (const key of keys) {
      // oxlint-disable-next-line no-await-in-loop -- one key at a time
      await invoke(stateTake, { key, scope: scopeName });
      removed += 1;
    }
  }
  say(`removed ${removed} state keys under ${base}`);
  await Effect.runPromise(Scope.close(scope, Exit.void));
  if (failed.length === 0) {
    rmSync(counts, { force: true });
    rmSync(logFile, { force: true });
  } else {
    say(`kept ${counts} and ${logFile}`);
  }
}
say(failed.length === 0 ? "passed" : `failed: ${failed.join("; ")}`);
process.exit(failed.length === 0 ? 0 : 1);
