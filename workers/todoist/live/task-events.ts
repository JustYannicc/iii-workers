// Proof of todoist::on-task-changed on a scratch engine (III_URL), against a stand-in for connect
// and Todoist (stand-in.ts, which registers as `connect`: never point this at an engine where the
// real connect runs). A subscriber that knows only the event's id must receive each change:
// while it observes, across a restart of the todoist worker, across a restart of the subscriber,
// and, with ENGINE_STOP and ENGINE_START set to shell commands, across a restart of the engine.
//
//   III_URL=ws://127.0.0.1:<port> node workers/todoist/live/task-events.ts
import { execSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { localEngineEnvironment } from "../../../scripts/engine-start.ts";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const failures: string[] = [];
const Received = Schema.Struct({
  event_id: Schema.String,
  kind: Schema.String,
  task_id: Schema.String,
});
const received = Schema.decodeUnknownSync(Schema.fromJsonString(Received));
const events: (typeof Received.Type)[] = [];
let syncs = 0;
let changed = 0;
const t0 = Date.now();
const log = (line: string) => {
  console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${line}`);
};

const start = (name: string, file: string) => {
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, III_URL: url },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    for (const line of chunk.split("\n")) {
      if (line.startsWith("EVENT ")) {
        const event = received(line.slice(6));
        events.push(event);
        log(`subscriber got ${event.task_id} ${event.kind}`);
      } else if (
        ["changed", "sync", "OBSERV"].some((prefix) => line.startsWith(prefix))
      ) {
        if (line.startsWith("sync ")) {
          syncs += 1;
        }
        if (line.startsWith("changed ")) {
          changed += 1;
        }
        log(`${name}: ${line}`);
      }
    }
  });
  child.stderr.resume();
  return child;
};

const stop = async (child: ChildProcess) => {
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
};

const check = (what: string, held: boolean) => {
  if (!held) {
    failures.push(what);
  }
  log(`${held ? "ok  " : "FAIL"} ${what}`);
};

const waitFor = async (what: string, done: () => boolean, ms = 60_000) => {
  const until = Date.now() + ms;
  while (!done()) {
    if (Date.now() > until) {
      failures.push(what);
      log(`FAIL ${what}`);
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- polling: each check waits for the one before.
    await sleep(200);
  }
  log(`ok   ${what}`);
};

const got = (task: string, kind: string) =>
  events.some((event) => event.task_id === task && event.kind === kind);

const driver = registerWorker(url, { workerName: "task-events-proof" });
const setPoll = async () => {
  // The worker's settings entry exists once it started; the shortest interval keeps this quick.
  for (let tries = 0; tries < 30; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another until the entry exists.
      await driver.call({
        function_id: "configuration::set",
        payload: {
          id: "todoist",
          value: { events_account: "", poll_seconds: 10 },
        },
      });
      return;
    } catch {
      // oxlint-disable-next-line no-await-in-loop -- one try after another until the entry exists.
      await sleep(1000);
    }
  }
  throw new Error("configuration::set never succeeded");
};

// A cursor left by an earlier run belongs to another stand-in: start from nothing.
await driver.call({
  function_id: "state::delete",
  payload: { key: "todoist::on-task-changed", scope: "changes" },
});

const standIn = start("stand-in", here("./stand-in.ts"));
const tell = (line: string) => {
  standIn.stdin?.write(`${line}\n`);
};
let todoist = start("todoist", here("../src/index.ts"));
await setPoll();
let subscriber = start("subscriber", here("./subscriber.ts"));

// While observed: the first poll only marks where now is, so a task from before is not reported.
tell("add before");
await waitFor("the first poll, which marks where now is", () => syncs >= 1);
tell("add a");
await waitFor("a created while observed", () => got("a", "created"));
// "before" would have come no later than "a": it did not.
check("nothing from before the first poll", !got("before", "created"));

// The todoist worker away: what changed meanwhile arrives after it is back.
await stop(todoist);
log("todoist worker stopped");
tell("add b");
tell("complete a");
await waitFor("the stand-in took both changes", () => changed >= 4);
todoist = start("todoist", here("../src/index.ts"));
await waitFor("b created after a worker restart", () => got("b", "created"));
await waitFor("a completed after a worker restart", () =>
  got("a", "completed")
);

// The only subscriber away: nothing is polled, and what changed arrives when one is back.
await stop(subscriber);
log("subscriber stopped");
tell("add c");
await waitFor("the stand-in took the change", () => changed >= 5);
const syncsWhileAway = syncs;
subscriber = start("subscriber", here("./subscriber.ts"));
await waitFor("c created after a subscriber restart", () =>
  got("c", "created")
);
check(
  "one poll for c, none while nobody observed",
  syncs === syncsWhileAway + 1
);

// The engine away.
const { ENGINE_START, ENGINE_STOP } = process.env;
if (ENGINE_STOP !== undefined && ENGINE_START !== undefined) {
  const engineEnv = localEngineEnvironment(process.env);
  log("engine stopping");
  execSync(ENGINE_STOP, { env: engineEnv, stdio: "inherit" });
  tell("add d");
  tell("delete b");
  await waitFor("the stand-in took both changes", () => changed >= 7);
  execSync(ENGINE_START, { env: engineEnv, stdio: "inherit" });
  log("engine started again");
  await waitFor(
    "d created after an engine restart",
    () => got("d", "created"),
    120_000
  );
  await waitFor(
    "b deleted after an engine restart",
    () => got("b", "deleted"),
    30_000
  );
} else {
  log("skipped the engine restart: ENGINE_STOP and ENGINE_START are not set");
}

const contents = events.filter((event) =>
  JSON.stringify(event).includes("private words")
);
if (contents.length > 0) {
  failures.push("an event carried a task's content");
}
const ids = events.map((event) => event.event_id);
log(
  `${events.length} events, ${new Set(ids).size} distinct: ${events.map((event) => `${event.task_id}:${event.kind}`).join(" ")}`
);

await Promise.all([stop(subscriber), stop(todoist), stop(standIn)]);
await driver.shutdown();
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
