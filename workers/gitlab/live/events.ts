// Proof of the three events on a scratch engine (III_URL): the worker as it runs, against a stand-in
// for connect and two GitLabs (stand-in.ts), and a subscriber that knows only the events' ids. Each
// change must arrive once, also what happened while the worker was stopped, and no word of a merge
// request, an issue or a branch may reach an event, the engine's logs or what the worker keeps.
//
//   pnpm engine
//   pnpm exec node --env-file=.env --import ./scripts/engine-check.ts workers/gitlab/live/events.ts
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { WORDS } from "../tests/fake-gitlab.ts";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const EVENTS = [
  "on-merge-request-changed",
  "on-issue-changed",
  "on-pipeline-finished",
];
const failures: string[] = [];
const readLine = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      event: Schema.String,
      input: Schema.Struct({
        account: Schema.String,
        event_id: Schema.String,
        iid: Schema.optionalKey(Schema.Int),
        kind: Schema.String,
        pipeline_id: Schema.optionalKey(Schema.Int),
      }),
    })
  )
);
const got: ReturnType<typeof readLine>[] = [];
const raw: string[] = [];
const done: number[] = [];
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
        const event = readLine(line.slice("EVENT ".length));
        got.push(event);
        log(`${event.event} ${event.input.kind} ${event.input.event_id}`);
      } else if (line.startsWith("DONE ")) {
        done.push(Number(line.slice("DONE ".length)));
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

const driver = registerWorker(url, { workerName: "gitlab-events-proof" });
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
const look = async (event: string) => {
  await askUntil(
    `gitlab::${event}::poll`,
    {},
    (said) => said.includes('"key"') && !/"skipped":"(?!first poll)/u.test(said)
  );
};
/** Forgets where an earlier run on this engine stopped: its GitLabs are gone, their ids come again. */
const startAfresh = async () => {
  await Promise.all(
    EVENTS.flatMap((event) =>
      ["work", "home"].map(async (key) => {
        await askUntil(`gitlab::${event}::poll::reset`, { key }, () => true);
      })
    )
  );
};
const lookAtAll = async () => {
  await Promise.all(EVENTS.map(look));
};

const standIn = start("./stand-in.ts");
/** Makes something happen in an account's GitLab, and answers its number. */
const happens = async (account: string, what: string, number = 0) => {
  const count = done.length;
  standIn.stdin.write(`${account} ${what} ${number}\n`);
  if (!(await until(() => done.length > count, 20))) {
    throw new Error(`the stand-in never made ${what} happen`);
  }
  return done.at(-1) ?? 0;
};
type Expected = readonly [account: string, kind: string, number: number];
const arrived = ([account, kind, number]: Expected) =>
  got.filter(
    ({ input }) =>
      input.account === account &&
      input.kind === kind &&
      (input.iid ?? input.pipeline_id) === number
  ).length;

let gitlab = start("../src/index.ts");
const subscriber = start("./subscriber.ts");
try {
  const old = await happens("work", "issue");
  await happens("work", "close", old);
  await startAfresh();
  // Where now is, in both accounts: what was there before is no event.
  await lookAtAll();

  const first = await happens("work", "merge-request");
  const second = await happens("home", "issue");
  const run = await happens("home", "pipeline");
  await lookAtAll();
  await happens("work", "merge", first);
  await happens("work", "reopen", old);
  await happens("home", "finish", run);
  await lookAtAll();

  // The worker away: what happens meanwhile is reported once it is back, by its own clock.
  await stop(gitlab);
  const away = await happens("home", "merge-request");
  await happens("home", "close", second);
  gitlab = start("../src/index.ts");

  const expected: readonly Expected[] = [
    ["work", "created", first],
    ["home", "created", second],
    ["work", "merged", first],
    ["work", "reopened", old],
    ["home", "failed", run],
    ["home", "created", away],
    ["home", "closed", second],
  ];
  await until(() => expected.every((each) => arrived(each) > 0), 60);
  // Time for a second copy to come, were there one: two more looks at everything.
  await lookAtAll();
  await lookAtAll();
  for (const each of expected) {
    check(`${each.join(" ")} arrived once`, arrived(each) === 1);
  }
  check("and nothing else did", got.length === expected.length);
  check("no event holds a word", !raw.join("\n").includes(WORDS));
  const logs = JSON.stringify(await ask("engine::logs::list", { limit: 1000 }));
  check("the logs know the events", logs.includes("on-pipeline-finished"));
  check("the logs hold no word", !logs.includes(WORDS));
  const kept = JSON.stringify(await ask("state::list", { scope: "changes" }));
  check("a cursor is kept", kept.includes("whose"));
  check("what is kept holds no word", !kept.includes(WORDS));
} finally {
  await Promise.all([stop(subscriber), stop(gitlab), stop(standIn)]);
  await driver.shutdown();
}
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
