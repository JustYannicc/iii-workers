// Proof of the event on a scratch engine (III_URL): the worker as it runs, against a stand-in for
// connect and two people's Vercel (stand-in.ts), and a subscriber that knows only the event's id.
// Each step of a deployment must arrive once, in a slow team and beside one that always fails, also
// what happened while the worker was stopped, and no word of a deployment may reach an event, the
// engine's logs or what the worker keeps.
//
//   pnpm engine
//   pnpm exec node --env-file=.env --import ./scripts/engine-check.ts workers/vercel/live/events.ts
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { WORDS } from "../tests/fake-vercel.ts";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const POLL = "vercel::on-deployment-changed::poll";
const failures: string[] = [];
const eventIn = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      account: Schema.String,
      deployment_id: Schema.String,
      event_id: Schema.String,
      kind: Schema.String,
      team: Schema.String,
    })
  )
);
const got: ReturnType<typeof eventIn>[] = [];
const raw: string[] = [];
const done: string[] = [];
const t0 = Date.now();
const log = (line: string) => {
  console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${line}`);
};

const start = (file: string) => {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL(file, import.meta.url))],
    { env: { ...process.env, III_URL: url }, stdio: ["pipe", "pipe", "pipe"] }
  );
  let rest = "";
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    const lines = `${rest}${chunk}`.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (line.startsWith("EVENT ")) {
        raw.push(line);
        const event = eventIn(line.slice("EVENT ".length));
        got.push(event);
        log(`${event.kind} ${event.event_id}`);
      } else if (line.startsWith("DONE ")) {
        done.push(line.slice("DONE ".length));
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
const until = async (holds: () => boolean, seconds: number) => {
  const end = Date.now() + seconds * 1000;
  while (!holds() && Date.now() < end) {
    // oxlint-disable-next-line no-await-in-loop -- polling: each check waits for the one before.
    await sleep(100);
  }
  return holds();
};

const driver = registerWorker(url, { workerName: "vercel-events-proof" });
const ask = async (function_id: string, payload: Schema.JsonObject) => {
  const answer: unknown = await driver.call({ function_id, payload });
  return answer;
};
/** Asks until the worker is up and answers as wanted. */
const askUntil = async (
  function_id: string,
  payload: Schema.JsonObject,
  wanted: (said: string) => boolean
) => {
  let said = "";
  for (let tries = 0; tries < 40; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another until it answers.
      said = JSON.stringify(await ask(function_id, payload));
      if (wanted(said)) {
        return;
      }
    } catch (error) {
      said = String(error);
    }
    // oxlint-disable-next-line no-await-in-loop -- one try after another until it answers.
    await sleep(500);
  }
  throw new Error(`${function_id} never answered: ${said}`);
};
/** Looks now, once the worker knows that somebody observes and no other look is under way. */
const look = async () => {
  await askUntil(
    POLL,
    {},
    (said) => said.includes('"key"') && !/"skipped":"(?!first poll)/u.test(said)
  );
};
/** Forgets where an earlier run on this engine stopped: its Vercels are gone, their ids come again. */
const startAfresh = async () => {
  await Promise.all(
    ["work", "home"].map(async (key) => {
      await askUntil(`${POLL}::reset`, { key }, () => true);
    })
  );
};

const standIn = start("./stand-in.ts");
/** Makes something happen in an account's Vercel, and answers the deployment's id. */
const happens = async (account: string, what: string, about: string) => {
  const count = done.length;
  standIn.stdin.write(`${account} ${what} ${about}\n`);
  if (!(await until(() => done.length > count, 20))) {
    throw new Error(`the stand-in never made ${what} happen`);
  }
  return done.at(-1) ?? "";
};
type Expected = readonly [account: string, kind: string, id: string];
const arrived = ([account, kind, id]: Expected) =>
  got.filter(
    (event) =>
      event.account === account &&
      event.kind === kind &&
      event.deployment_id === id
  ).length;

let vercel = start("../src/index.ts");
const subscriber = start("./subscriber.ts");
try {
  // Before the first look: one is over, one began an hour ago and still builds.
  await happens("work", "finish", await happens("work", "build", "team_a"));
  const long = await happens("work", "began-long-ago", "team_b");
  await startAfresh();
  await look();

  const live = await happens("work", "build-live", "team_a");
  const slow = await happens("home", "build", "team_slow");
  await look();
  await happens("work", "finish", live);
  await happens("work", "finish", long);
  await happens("home", "fail", slow);
  await look();

  // The worker away: what happens meanwhile is reported once it is back, by its own clock.
  await stop(vercel);
  await happens("work", "promote", live);
  const away = await happens("home", "build", "team_h");
  await happens("home", "cancel", away);
  vercel = start("../src/index.ts");

  const expected: readonly Expected[] = [
    ["work", "created", live],
    ["work", "ready", live],
    ["work", "promoted", live],
    ["work", "ready", long],
    ["home", "created", slow],
    ["home", "failed", slow],
    ["home", "created", away],
    ["home", "canceled", away],
  ];
  await until(() => expected.every((each) => arrived(each) > 0), 60);
  // Time for a second copy to come, were there one: two more looks.
  await look();
  await look();
  for (const each of expected) {
    check(`${each.join(" ")} arrived once`, arrived(each) === 1);
  }
  check("and nothing else did", got.length === expected.length);
  check("no event holds a word", !raw.join("\n").includes(WORDS));
  const logs = JSON.stringify(await ask("engine::logs::list", { limit: 1000 }));
  check("the logs know the event", logs.includes("on-deployment-changed"));
  check("the logs say that a team fails", logs.includes("team_failed"));
  check("the logs hold no word", !logs.includes(WORDS));
  const kept = JSON.stringify(await ask("state::list", { scope: "changes" }));
  check("a cursor is kept", kept.includes("whose"));
  check("what is kept holds no word", !kept.includes(WORDS));
} finally {
  await Promise.all([stop(subscriber), stop(vercel), stop(standIn)]);
  await driver.shutdown();
}
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
