// Proof of the event on a scratch engine (III_URL): the worker as it runs, against a stand-in for
// connect and three Jira sites (stand-in.ts), and a subscriber that knows only the event's id. Each
// change must arrive once, also what happened while the worker was stopped, and no word of an issue
// may reach an event, the engine's logs or what the worker keeps.
//
//   pnpm engine
//   pnpm exec node --env-file=.env --import ./scripts/engine-check.ts workers/jira/live/events.ts
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { WORDS } from "../tests/fake-issues.ts";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const POLL = "jira::on-issue-changed::poll";
const failures: string[] = [];
const eventIn = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      account: Schema.String,
      event_id: Schema.String,
      issue_id: Schema.String,
      kind: Schema.String,
      site: Schema.String,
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

const driver = registerWorker(url, { workerName: "jira-events-proof" });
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
/** Forgets where an earlier run on this engine stopped: its sites are gone, their ids come again. */
const startAfresh = async () => {
  await Promise.all(
    ["work", "home"].map(async (key) => {
      await askUntil(`${POLL}::reset`, { key }, () => true);
    })
  );
};

const standIn = start("./stand-in.ts");
type Where = readonly [account: string, site: string];
/** Makes something happen at a site, and answers the issue's id. */
const happens = async ([account, site]: Where, what: string, id = "") => {
  const count = done.length;
  standIn.stdin.write(`${account} ${site} ${what} ${id}\n`);
  if (!(await until(() => done.length > count, 20))) {
    throw new Error(`the stand-in never made ${what} happen`);
  }
  return done.at(-1) ?? "";
};
const FIRST: Where = ["work", "cloud-1"];
const SECOND: Where = ["work", "cloud-2"];
const HOME: Where = ["home", "cloud-3"];
type Expected = readonly [where: Where, kind: string, id: string];
const arrived = ([[account, site], kind, id]: Expected) =>
  got.filter(
    (event) =>
      event.account === account &&
      event.site === site &&
      event.kind === kind &&
      event.issue_id === id
  ).length;

let jira = start("../src/index.ts");
const subscriber = start("./subscriber.ts");
try {
  const old = await happens(FIRST, "issue");
  await happens(FIRST, "comment", old);
  await startAfresh();
  // Where now is, at every site: what was there before is no event.
  await look();

  const one = await happens(FIRST, "issue");
  const two = await happens(SECOND, "issue");
  const three = await happens(HOME, "issue");
  await look();
  await happens(FIRST, "done", one);
  await happens(FIRST, "comment", old);
  await happens(SECOND, "start", two);
  await look();

  // The worker away: what happens meanwhile is reported once it is back, by its own clock.
  await stop(jira);
  const away = await happens(SECOND, "issue");
  await happens(HOME, "comment", three);
  jira = start("../src/index.ts");

  const expected: readonly Expected[] = [
    [FIRST, "created", one],
    [SECOND, "created", two],
    [HOME, "created", three],
    [FIRST, "done", one],
    [FIRST, "commented", old],
    [SECOND, "status_changed", two],
    [SECOND, "created", away],
    [HOME, "commented", three],
  ];
  await until(() => expected.every((each) => arrived(each) > 0), 60);
  // Time for a second copy to come, were there one: two more looks at everything.
  await look();
  await look();
  for (const each of expected) {
    check(`${each.flat().join(" ")} arrived once`, arrived(each) === 1);
  }
  check("and nothing else did", got.length === expected.length);
  check("no event holds a word", !raw.join("\n").includes(WORDS));
  const logs = JSON.stringify(await ask("engine::logs::list", { limit: 1000 }));
  check("the logs know the event", logs.includes("on-issue-changed"));
  check("the logs hold no word", !logs.includes(WORDS));
  const kept = JSON.stringify(await ask("state::list", { scope: "changes" }));
  check("a cursor is kept", kept.includes("whose"));
  check("what is kept holds no word", !kept.includes(WORDS));
} finally {
  await Promise.all([stop(subscriber), stop(jira), stop(standIn)]);
  await driver.shutdown();
}
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
