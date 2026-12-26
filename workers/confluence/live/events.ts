// Proof of the events on a scratch engine (III_URL): the worker as it runs, against a stand-in for
// connect and three Confluence sites (stand-in.ts), and a subscriber that knows only the events' ids.
// Each change must arrive once, also what happened while the worker was stopped, and no word of a page
// may reach an event, the engine's logs or what the worker keeps.
//
//   pnpm engine
//   pnpm exec node --env-file=.env --import ./scripts/engine-check.ts workers/confluence/live/events.ts
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { WORDS } from "../tests/fake-content.ts";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const POLLS = [
  "confluence::on-page-changed::poll",
  "confluence::on-blogpost-changed::poll",
];
const failures: string[] = [];
const eventIn = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      account: Schema.String,
      event_id: Schema.String,
      blogpost_id: Schema.optionalKey(Schema.String),
      kind: Schema.String,
      page_id: Schema.optionalKey(Schema.String),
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

const driver = registerWorker(url, { workerName: "confluence-events-proof" });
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
/**
 * Looks now, once the worker knows that somebody observes and no other look is under way, and again
 * until what was found is sent.
 */
const look = async () => {
  for (const poll of POLLS) {
    // oxlint-disable-next-line no-await-in-loop -- one look after the other, as the worker's clocks do.
    await askUntil(
      poll,
      {},
      (said) =>
        said.includes('"key"') &&
        !said.includes('"more":true') &&
        !/"skipped":"(?!first poll)/u.test(said)
    );
  }
};
/** Forgets where an earlier run on this engine stopped: its sites are gone, their ids come again. */
const startAfresh = async () => {
  await Promise.all(
    POLLS.flatMap((poll) =>
      ["work", "home"].map(async (key) => {
        await askUntil(`${poll}::reset`, { key }, () => true);
      })
    )
  );
};

const standIn = start("./stand-in.ts");
type Where = readonly [account: string, site: string];
/** Makes something happen at a site, and answers its id. */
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
type Content = "page" | "post";
type Expected = readonly [
  where: Where,
  content: Content,
  kind: string,
  id: string,
];
const arrived = ([[account, site], content, kind, id]: Expected) =>
  got.filter(
    (event) =>
      event.account === account &&
      event.site === site &&
      event.kind === kind &&
      (content === "page" ? event.page_id : event.blogpost_id) === id
  ).length;

let confluence = start("../src/index.ts");
const subscriber = start("./subscriber.ts");
try {
  const old = await happens(FIRST, "page");
  const oldPost = await happens(HOME, "post");
  await startAfresh();
  // Where now is, at every site: what was there before is no event.
  await look();

  const one = await happens(FIRST, "page");
  const two = await happens(SECOND, "page");
  const three = await happens(HOME, "page");
  const post = await happens(SECOND, "post");
  await look();
  await happens(FIRST, "edit-page", old);
  await happens(SECOND, "edit-page", two);
  await happens(HOME, "edit-post", oldPost);
  await look();

  // The worker away: what happens meanwhile is reported once it is back, by its own clocks. Two
  // changes of one page are one event.
  await stop(confluence);
  const away = await happens(SECOND, "page");
  await happens(HOME, "edit-page", three);
  await happens(HOME, "edit-page", three);
  await happens(SECOND, "edit-post", post);
  confluence = start("../src/index.ts");

  const expected: readonly Expected[] = [
    [FIRST, "page", "created", one],
    [SECOND, "page", "created", two],
    [HOME, "page", "created", three],
    [SECOND, "post", "created", post],
    [FIRST, "page", "changed", old],
    [SECOND, "page", "changed", two],
    [HOME, "post", "changed", oldPost],
    [SECOND, "page", "created", away],
    [HOME, "page", "changed", three],
    [SECOND, "post", "changed", post],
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
  check("the logs know the events", logs.includes("on-page-changed"));
  check("the logs hold no word", !logs.includes(WORDS));
  const kept = JSON.stringify(await ask("state::list", { scope: "changes" }));
  check("a cursor is kept", kept.includes("whose"));
  check("what is kept holds no word", !kept.includes(WORDS));
} finally {
  await Promise.all([stop(subscriber), stop(confluence), stop(standIn)]);
  await driver.shutdown();
}
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
