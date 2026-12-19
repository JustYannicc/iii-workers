// Proof of youtube::on-upload and youtube::on-live on a scratch engine (III_URL), against a stand-in
// for connect and YouTube (stand-in.ts, which registers as `connect`: never point this at an engine
// where the real connect runs). A subscriber that knows only the events' ids must receive each
// change once: while it observes, across a restart of the youtube worker, across a restart of the
// subscriber, and, with ENGINE_STOP and ENGINE_START set to shell commands run from the repository
// root, across a restart of the engine (whose address is read again from .env). Then a raise that
// fails every time (raise-sink.ts holds the event's id) must end in gave_up once, and the next
// change must go out as before. Looks are driven by calling youtube::on-upload::poll.
//
//   III_URL=ws://127.0.0.1:<port> ENGINE_STOP='pnpm engine stop' \
//     ENGINE_START='pnpm engine --with cron' node workers/youtube/live/events.ts
import { execSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { localEngineEnvironment } from "../../../scripts/engine-start.ts";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const root = here("../../..");
const ENV_URL = /^III_URL=(?<url>\S+)$/mu;
const POLL = "youtube::on-upload::poll";
const ACCOUNT = "home";
// What the stand-in's connect says of the person, and their own channel: never in an event.
const PRIVATE = ["person@example.com", "google-id-4471", "UCownchannel9"];
const ATTEMPTS = 2;
// changes() waits 10 s after a worker starts before its clock's first tick: a look driven while
// that tick runs is skipped as "already polling", and one driven after it is the proof's alone.
const FIRST_TICK_MS = 12_000;

const urlAtStart = process.env.III_URL;
if (urlAtStart === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
let url = urlAtStart;
const failures: string[] = [];
const t0 = Date.now();
const log = (line: string) => {
  const since = ((Date.now() - t0) / 1000).toFixed(1).padStart(6);
  console.log(`${new Date().toISOString()} ${since}s ${line}`);
};

const Received = Schema.Struct({
  event: Schema.String,
  input: Schema.Struct({
    account: Schema.String,
    event_id: Schema.String,
    item: Schema.Struct({
      id: Schema.String,
      kind: Schema.String,
      live: Schema.optionalKey(Schema.Boolean),
      url: Schema.String,
    }),
  }),
});
const received = Schema.decodeUnknownSync(Schema.fromJsonString(Received));
const Fields = Schema.Struct({
  input: Schema.Record(Schema.String, Schema.Json),
});
const fieldsOf = Schema.decodeUnknownSync(Schema.fromJsonString(Fields));

const lookFields = {
  codes: Schema.optionalKey(Schema.Array(Schema.String)),
  emitted: Schema.Int,
  gave_up: Schema.optionalKey(Schema.Array(Schema.String)),
  said: Schema.optionalKey(Schema.Array(Schema.String)),
  skipped: Schema.optionalKey(Schema.String),
};
const PollAnswer = Schema.Struct({
  ...lookFields,
  looks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...lookFields,
        failed: Schema.optionalKey(Schema.String),
      })
    )
  ),
});
type Answer = typeof PollAnswer.Type;
const pollAnswer = Schema.decodeUnknownSync(PollAnswer);

const events: (typeof Received.Type)[] = [];
const lines: string[] = [];
const history: string[] = [];
const seen = { changed: 0, observing: 0, ready: 0, swallowed: 0 };

const children = new Set<ChildProcess>();
// Whatever this proof started goes with it, a failed run included.
process.on("exit", () => {
  for (const child of children) {
    child.kill("SIGTERM");
  }
});

const start = (name: string, file: string, replay: readonly string[] = []) => {
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, III_URL: url },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.add(child);
  child.on("exit", () => {
    children.delete(child);
  });
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    for (const line of chunk.split("\n")) {
      if (line.startsWith("EVENT ")) {
        const event = received(line.slice(6));
        events.push(event);
        lines.push(line.slice(6));
        log(`subscriber got ${event.event} ${event.input.event_id}`);
      } else if (
        ["changed", "OBSERV", "READY", "SWALLOWED"].some((prefix) =>
          line.startsWith(prefix)
        )
      ) {
        seen.swallowed += line.startsWith("SWALLOWED ") ? 1 : 0;
        seen.changed += line.startsWith("changed ") ? 1 : 0;
        seen.observing += line === "OBSERVING" ? 1 : 0;
        seen.ready += line === "READY" ? 1 : 0;
        log(`${name}: ${line}`);
      }
    }
  });
  child.stderr.resume();
  child.stdin.write(replay.map((line) => `${line}\n`).join(""));
  return child;
};

const stop = async (child: ChildProcess) => {
  if (child.exitCode !== null) {
    return;
  }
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

const idOf = (kind: "upload" | "live", video: string) =>
  `youtube:${ACCOUNT}:${kind}:${video}`;
const times = (eventId: string) =>
  events.filter((event) => event.input.event_id === eventId).length;
const noneTwice = () => {
  const ids = events.map((event) => event.input.event_id);
  return new Set(ids).size === ids.length;
};

let driver = registerWorker(url, { workerName: "youtube-events-proof" });
let standIn = start("stand-in", here("./stand-in.ts"));
let standInUp = true;
// A change at the stand-in, with the time it happened; kept, so a stand-in started again after the
// engine's restart has every change before it.
const tell = (verb: "upload" | "live", channel: string, video: string) => {
  const line = `${verb} ${channel} ${video} ${new Date().toISOString()}`;
  history.push(line);
  if (standInUp) {
    standIn.stdin?.write(`${line}\n`);
  }
  log(
    `change: ${verb} ${channel} ${video}${standInUp ? "" : " (kept for the stand-in)"}`
  );
};

let workerStartedAt = 0;
const startWorker = () => {
  workerStartedAt = Date.now();
  return start("youtube", here("../src/index.ts"));
};
const pastFirstTick = async () => {
  await waitFor("past the clock's first tick", () => {
    const since = Date.now() - workerStartedAt;
    return since > FIRST_TICK_MS;
  });
};

// The worker's settings entry exists once it started. The clock is set to its longest interval,
// so the looks are the ones this proof drives; a raise is tried on ATTEMPTS looks.
const setSettings = async () => {
  for (let tries = 0; tries < 30; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another until the entry exists.
      await driver.call({
        function_id: "configuration::set",
        payload: {
          id: "youtube",
          value: { check_every_minutes: 1440, event_attempts: ATTEMPTS },
        },
      });
      log(`settings: check_every_minutes 1440, event_attempts ${ATTEMPTS}`);
      return;
    } catch {
      // oxlint-disable-next-line no-await-in-loop -- one try after another until the entry exists.
      await sleep(1000);
    }
  }
  throw new Error("configuration::set never succeeded");
};

const skippedOf = (answer: Answer) =>
  answer.skipped ?? answer.looks?.[0]?.skipped;
const codesOf = (answer: Answer) => [
  ...(answer.codes ?? []),
  ...(answer.looks?.flatMap((one) => one.codes ?? []) ?? []),
];
const gaveUpOf = (answer: Answer) => answer.gave_up ?? [];
const describe = (answer: Answer) => {
  const failed = answer.looks?.[0]?.failed;
  const said = answer.looks?.flatMap((one) => one.said ?? []) ?? [];
  return [
    `emitted ${answer.emitted}`,
    `codes [${[...new Set(codesOf(answer))].join(" ")}]`,
    `gave_up [${gaveUpOf(answer).join(" ")}]`,
    ...(said.length > 0 ? [`said [${said.join(" ")}]`] : []),
    ...(failed === undefined ? [] : [`failed ${failed}`]),
  ].join(", ");
};

// One look now: the poll's answer. A look skipped because another runs (the clock's) is asked
// again, and so is a call made before the worker's functions are there.
const look = async (why: string): Promise<Answer> => {
  for (let tries = 0; tries < 60; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one look after another: the next waits for this one.
      const raw: unknown = await driver.call({
        function_id: POLL,
        payload: {},
        timeoutMs: 180_000,
      });
      const answer = pollAnswer(raw);
      const skipped = skippedOf(answer);
      if (
        skipped !== "already polling" &&
        skipped !== "another copy is looking"
      ) {
        log(`look (${why}): ${describe(answer)}`);
        return answer;
      }
    } catch (error) {
      log(`look (${why}) not yet: ${String(error).slice(0, 160)}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- one try after another until a look runs.
    await sleep(1000);
  }
  throw new Error(`no look ran (${why})`);
};

// Looks until `done`, at most `most` looks, then waits for it as for any delivery.
const lookUntil = async (what: string, done: () => boolean, most = 4) => {
  for (let n = 0; n < most && !done(); n += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one look after another: the next waits for this one.
    await look(what);
    // oxlint-disable-next-line no-await-in-loop -- a delivery trails the raise's answer a little.
    await sleep(500);
  }
  await waitFor(what, done, 10_000);
};

// One change raised once: looked for until it arrives, then one look more, which must not raise
// it again.
const arrivesOnce = async (
  label: string,
  kind: "upload" | "live",
  video: string
) => {
  const id = idOf(kind, video);
  await lookUntil(`${label}: ${id} arrives`, () => times(id) > 0);
  await look(`${label}: once more`);
  await sleep(1000);
  check(`${label}: ${id} received exactly once`, times(id) === 1);
  check(`${label}: no event_id received twice so far`, noneTwice());
};

const readUrl = () => {
  const found = ENV_URL.exec(readFileSync(`${root}/.env`, "utf-8"))?.groups
    ?.url;
  if (found === undefined) {
    throw new Error(".env names no III_URL after the engine started again");
  }
  return found;
};

// A cursor left by an earlier run belongs to another stand-in: start from nothing.
await Promise.all(
  ["youtube::on-upload", "youtube::on-upload#due"].map(async (key) => {
    await driver.call({
      function_id: "state::delete",
      payload: { key, scope: "changes" },
    });
  })
);

await waitFor("the stand-in is up", () => seen.ready >= 1);
// An observer is pending until the observed function's host is there: the worker comes first.
// Its clock's first tick passes while nothing observes, so the first look is the proof's.
let worker = startWorker();
await setSettings();
await pastFirstTick();
let subscriber = start("subscriber", here("./subscriber.ts"));
await waitFor(
  "1. the subscriber observes both events",
  () => seen.observing >= 1
);

// 2. The first look is a starting point: what the channels hold now raises nothing.
const first = await look("the first look");
check(
  "2. the first look is a starting point",
  codesOf(first).includes("starting_point")
);
check("2. the first look raised nothing", first.emitted === 0);
await pastFirstTick();
await look("a look with nothing new");
check("2. nothing received from before the first look", events.length === 0);

// 3. One upload and one channel going live, each raised once, on its own event.
tell("upload", "UCalpha", "up1");
await arrivesOnce("3. a new upload", "upload", "up1");
tell("live", "UCbeta", "live1");
await arrivesOnce("3. a channel going live", "live", "live1");
const upload = events.find((e) => e.input.event_id === idOf("upload", "up1"));
const live = events.find((e) => e.input.event_id === idOf("live", "live1"));
check(
  "3. the upload came on youtube::on-upload as a video",
  upload?.event === "youtube::on-upload" &&
    upload.input.item.id === "up1" &&
    upload.input.item.kind === "video" &&
    upload.input.item.live === undefined
);
check(
  "3. the live stream came on youtube::on-live as a live stream",
  live?.event === "youtube::on-live" &&
    live.input.item.id === "live1" &&
    live.input.item.kind === "stream" &&
    live.input.item.live === true
);
check(
  "3. each payload is event_id, account (connect's label) and item, nothing else",
  lines.every((line) => {
    const keys = Object.keys(fieldsOf(line).input).toSorted().join(",");
    return keys === "account,event_id,item";
  }) && events.every((event) => event.input.account === ACCOUNT)
);
check(
  "3. no payload carries the person's email, Google id or own channel",
  lines.every((line) => PRIVATE.every((word) => !line.includes(word)))
);

// 4a. The worker away: what came out meanwhile arrives once it is back, and so does what comes
// after.
await stop(worker);
log("youtube worker stopped");
tell("upload", "UCalpha", "w1");
await waitFor("the stand-in took the change", () => seen.changed >= 3);
worker = startWorker();
await arrivesOnce("4a. made while the worker was away", "upload", "w1");
await pastFirstTick();
tell("upload", "UCbeta", "w2");
await arrivesOnce("4a. made after the worker restarted", "upload", "w2");

// 4b. The only subscriber away: nothing is raised for nobody, and the change arrives once one is
// back.
await stop(subscriber);
log("subscriber stopped");
tell("upload", "UCalpha", "s1");
const away = await look("nobody observes");
check(
  "4b. a look with nobody observing raises nothing",
  away.emitted === 0 && skippedOf(away) === "nobody observes"
);
const observed = seen.observing;
subscriber = start("subscriber", here("./subscriber.ts"));
await waitFor("the subscriber observes again", () => seen.observing > observed);
await arrivesOnce("4b. made while the subscriber was away", "upload", "s1");
tell("upload", "UCbeta", "s2");
await arrivesOnce("4b. made after the subscriber restarted", "upload", "s2");

// 4c. The engine away: everything on it stops, and what came out meanwhile arrives once it and
// they are back (the cursor survived in state), and so does what comes after.
const { ENGINE_START, ENGINE_STOP } = process.env;
if (ENGINE_STOP === undefined || ENGINE_START === undefined) {
  check(
    "4c. ENGINE_STOP and ENGINE_START are set for the engine restart",
    false
  );
} else {
  await Promise.all([stop(subscriber), stop(worker), stop(standIn)]);
  standInUp = false;
  await driver.shutdown();
  const engineEnv = localEngineEnvironment(process.env);
  log("engine stopping");
  execSync(ENGINE_STOP, { cwd: root, env: engineEnv, stdio: "inherit" });
  tell("upload", "UCalpha", "e1");
  execSync(ENGINE_START, { cwd: root, env: engineEnv, stdio: "inherit" });
  url = readUrl();
  log(
    `engine started again; III_URL read again from .env${url === urlAtStart ? " (same address)" : " (a new address)"}`
  );
  driver = registerWorker(url, { workerName: "youtube-events-proof" });
  const { ready } = seen;
  standIn = start("stand-in", here("./stand-in.ts"), history);
  standInUp = true;
  await waitFor("the stand-in is up again", () => seen.ready > ready);
  worker = startWorker();
  const back = seen.observing;
  subscriber = start("subscriber", here("./subscriber.ts"));
  await waitFor("the subscriber observes again", () => seen.observing > back);
  await arrivesOnce("4c. made while the engine was away", "upload", "e1");
  await pastFirstTick();
  tell("upload", "UCbeta", "e2");
  await arrivesOnce("4c. made after the engine restarted", "upload", "e2");
}

// 5. A raise that fails every time. The sink registers youtube::on-upload before the worker
// does, so the worker's raises reach it and time out: tried on ATTEMPTS looks, then given up on
// once, and never raised or reported again.
await stop(worker);
log("youtube worker stopped");
const sinkReady = seen.ready;
const sink = start("raise-sink", here("./raise-sink.ts"));
await waitFor(
  "the raise sink holds youtube::on-upload",
  () => seen.ready > sinkReady
);
worker = startWorker();
await pastFirstTick();
await look("before the change that cannot be raised");
const gone = idOf("upload", "gone1");
tell("upload", "UCalpha", "gone1");
const answers: Answer[] = [];
for (
  let n = 0;
  n < ATTEMPTS + 2 && !answers.some((one) => gaveUpOf(one).includes(gone));
  n += 1
) {
  // oxlint-disable-next-line no-await-in-loop -- one look after another: the next waits for this one.
  answers.push(await look(`5. raising ${gone} into the sink`));
}
const gaveUpAt = answers.findIndex((one) => gaveUpOf(one).includes(gone));
check(
  `5. every try before giving up failed as raise_failed (${gaveUpAt} looks)`,
  gaveUpAt === ATTEMPTS &&
    answers
      .slice(0, gaveUpAt)
      .every((one) => codesOf(one).includes("raise_failed"))
);
check(
  `5. the sink took ${gone} on exactly ${ATTEMPTS} tries (event_attempts)`,
  seen.swallowed === ATTEMPTS
);
check(
  `5. look ${gaveUpAt + 1} said gave_up with ${gone}, and only that look`,
  answers.filter((one) => gaveUpOf(one).includes(gone)).length === 1 &&
    answers[gaveUpAt] !== undefined &&
    codesOf(answers[gaveUpAt]).includes("gave_up")
);
const after = [
  await look("5. after giving up"),
  await look("5. after giving up, again"),
];
check(
  `5. the looks after it neither raise nor report ${gone} again`,
  after.every(
    (one) =>
      one.emitted === 0 &&
      !gaveUpOf(one).includes(gone) &&
      !codesOf(one).includes("raise_failed")
  ) && seen.swallowed === ATTEMPTS
);
check(`5. the subscriber never received ${gone}`, times(gone) === 0);
// On iii 0.27.1 the id leaves with the worker that registered it first: the youtube worker's own
// later registration does not take its place, so its raises are refused (function_not_found)
// until it registers the id again. A refused raise never landed: it stays due, costs no try, and
// goes out once the id is served again.
await stop(sink);
log("raise sink stopped");
tell("upload", "UCbeta", "after1");
const refused = await look("5. the sink gone, the id not served");
const listed: unknown = await driver.call({
  function_id: "engine::functions::list",
  payload: {},
});
log(
  `youtube::on-upload ${JSON.stringify(listed).includes('"youtube::on-upload"') ? "is" : "is not"} listed by the engine`
);
check(
  `5. a raise refused while nobody serves the id is said as raise_refused and stays due`,
  codesOf(refused).includes("raise_refused") &&
    times(idOf("upload", "after1")) === 0
);
await stop(worker);
worker = startWorker();
log("youtube worker started again, registering its events");
await arrivesOnce(
  "5. the refused change once the worker serves the id again",
  "upload",
  "after1"
);
await pastFirstTick();
tell("upload", "UCalpha", "after2");
await arrivesOnce("5. a new change after that", "upload", "after2");

const ids = events.map((event) => event.input.event_id);
log(
  `${events.length} events received, ${new Set(ids).size} distinct: ${ids.join(" ")}`
);
check("no event_id was received twice", noneTwice());
check(
  "no payload carried the person's email, Google id or own channel",
  lines.every((line) => PRIVATE.every((word) => !line.includes(word)))
);

await Promise.all([stop(subscriber), stop(worker), stop(standIn)]);
await driver.shutdown();
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
