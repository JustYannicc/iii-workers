// Proof of twitch::on-live and twitch::on-past-broadcast on a scratch engine (III_URL), against a
// stand-in for connect and Twitch (stand-in.ts, which registers as `connect`: never point this at
// an engine where the real connect runs). A subscriber that knows only the events' ids must
// receive each change once: while it observes, across a restart of the twitch worker, across a
// restart of the subscriber, and, with ENGINE_STOP and ENGINE_START set to shell commands (run from
// the repository root, which then holds the engine's address in .env), across a restart of the
// engine. Last, a raise that never answers (raise-sink.ts holds twitch::on-live) is given up once.
//
//   III_URL=ws://127.0.0.1:<port> node workers/twitch/live/events.ts
import { execSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { PollOutput } from "iii-effect-adapters/changes";
import { registerWorker } from "iii-sdk";

import { localEngineEnvironment } from "../../../scripts/engine-start.ts";
import { Happened } from "../src/contracts-events.ts";

const first = process.env.III_URL;
if (first === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
let url = first;
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const root = here("../../../");
const failures: string[] = [];

const LABEL = "main";
const PERSON = ["quiet_viewer", "900000001", "@"];
const RECORDING_MS = 10 * 60 * 1000;
const POLL = "twitch::on-live::poll";

const Received = Schema.Struct({ event: Schema.String, input: Happened });
const received = Schema.decodeUnknownSync(Schema.fromJsonString(Received));
const decodeLook = Schema.decodeUnknownSync(PollOutput);
const events: { readonly event: string; readonly payload: Happened }[] = [];
const raw: string[] = [];
let walks = 0;
// When the stand-in last answered a walk, whichever look read it (by hand or the worker's clock).
let lastWalkAt = 0;
let changed = 0;
let held = 0;
let sinkReady = false;
let observing = 0;
const t0 = Date.now();
const log = (line: string) => {
  console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${line}`);
};

const onLine = (name: string, line: string) => {
  if (line.startsWith("EVENT ")) {
    const event = received(line.slice(6));
    events.push({ event: event.event, payload: event.input });
    raw.push(line.slice(6));
    log(`subscriber got ${event.event} ${event.input.event_id}`);
    return;
  }
  if (line.startsWith("walk ")) {
    walks += 1;
    lastWalkAt = Date.now();
  } else if (line.startsWith("changed ")) {
    changed += 1;
  } else if (line.startsWith("SINK held")) {
    held += 1;
  } else if (line === "SINK registered") {
    sinkReady = true;
  } else if (line === "OBSERVING") {
    observing += 1;
  }
  if (
    ["changed", "walk", "OBSERV", "SINK"].some((prefix) =>
      line.startsWith(prefix)
    )
  ) {
    log(`${name}: ${line}`);
  }
};

const start = (name: string, file: string) => {
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, III_URL: url },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    for (const line of chunk.split("\n")) {
      onLine(name, line);
    }
  });
  child.stderr.resume();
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

const check = (what: string, held_: boolean) => {
  if (!held_) {
    failures.push(what);
  }
  log(`${held_ ? "ok  " : "FAIL"} ${what}`);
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

const idOf = (kind: "live" | "past-broadcast", id: string) =>
  `twitch:${LABEL}:${kind}:${id}`;
const times = (eventId: string) =>
  events.filter((one) => one.payload.event_id === eventId).length;
const got = (eventId: string) => times(eventId) > 0;

let driver = registerWorker(url, { workerName: "twitch-events-proof" });

/** One call of the driver, tried again while the engine or the worker is not there yet. */
const callUntil = async (
  functionId: string,
  payload: Schema.Json,
  timeoutMs = 30_000
) => {
  for (let tries = 0; tries < 60; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another until it answers.
      const answer: unknown = await driver.call({
        function_id: functionId,
        payload,
        timeoutMs,
      });
      return answer;
    } catch (error) {
      if (tries % 10 === 0) {
        log(`${functionId} not answering yet: ${String(error).slice(0, 120)}`);
      }
      // oxlint-disable-next-line no-await-in-loop -- one try after another until it answers.
      await sleep(1000);
    }
  }
  throw new Error(`${functionId} never answered`);
};

const looks: (typeof PollOutput.Type)[] = [];

/** One look, by hand: the poll called through the engine, again while another look runs. */
const look = async (why: string) => {
  for (let tries = 0; tries < 30; tries += 1) {
    // Above the look's limit (2 minutes): a raise that times out takes 30 s.
    // oxlint-disable-next-line no-await-in-loop -- one look after another until one runs.
    const answer = decodeLook(await callUntil(POLL, {}, 150_000));
    const busy =
      answer.skipped === "already polling" ||
      answer.skipped === "another copy is looking";
    if (!busy) {
      looks.push(answer);
      log(`look (${why}): ${JSON.stringify(answer)}`);
      return answer;
    }
    // oxlint-disable-next-line no-await-in-loop -- one look after another until one runs.
    await sleep(1000);
  }
  throw new Error("every look was skipped");
};

const settle = async () => {
  // The worker's settings entry exists once it started: looks only by hand, every walk read anew,
  // and a raise given up after its second try.
  await callUntil("configuration::set", {
    id: "twitch",
    value: {
      event_attempts: 2,
      events_poll_minutes: 1440,
      pace_ms: 0,
      release_cache_seconds: 0,
    },
  });
};

// Twitch's changes, each with its time, so a stand-in started again is told the same story.
const story: string[] = [];
let standIn = start("stand-in", here("./stand-in.ts"));
const tell = (line: string) => {
  story.push(line);
  standIn.stdin?.write(`${line}\n`);
};
const goLive = (channel: number, stream: string) => {
  tell(`live ${channel} ${stream} ${Date.now()}`);
};
/** Ends `stream` as past broadcast `video`, over long enough that a look counts it. */
const endOver = async (stream: string, video: string) => {
  // It ended after the last walk was read, whichever look read it (a past broadcast that ended
  // before the last look's window is behind the cursor), and ten minutes before the next walk.
  await waitFor(
    `a second since the last walk, before ${stream} ends`,
    () => Date.now() - lastWalkAt > 1000
  );
  tell(`end ${stream} ${video} ${Date.now() - RECORDING_MS - 500}`);
};

let twitch = start("twitch", here("../src/index.ts"));
let twitchStarted = Date.now();
await settle();
// A record left by an earlier run belongs to another stand-in: start from nothing.
log(`reset: ${JSON.stringify(await callUntil(`${POLL}::reset`, {}))}`);
// The worker's clock looks 10 s after it starts, and then every events_poll_minutes: with nobody
// observing yet, that first tick passes and every look is made by hand.
await waitFor(
  "the worker's first tick passed, unobserved",
  () => Date.now() - twitchStarted > 11_000
);

// ── 1. Observed, and a starting point ──
let subscriber = start("subscriber", here("./subscriber.ts"));
await waitFor("the subscriber observes both events", () => observing >= 1);
goLive(0, "500");
await waitFor("the stand-in took the change", () => changed >= 1);
const starting = await look("the first");
check(
  "the first look is the starting point and raises nothing",
  (starting.codes ?? []).includes("starting_point") && starting.emitted === 0
);
check("no event after the first look", events.length === 0);

// ── 3. One channel going live, its stream ending as a past broadcast ──
goLive(1, "501");
await waitFor("the stand-in took the change", () => changed >= 2);
await look("501 live");
await waitFor("on-live for 501", () => got(idOf("live", "501")));
await endOver("501", "601");
await waitFor("the stand-in took the change", () => changed >= 3);
await look("501 over as 601");
await waitFor("on-past-broadcast for 601", () =>
  got(idOf("past-broadcast", "601"))
);
check("nothing for 500, live before the first look", !got(idOf("live", "500")));
const live501 = events.find(
  (one) => one.payload.event_id === idOf("live", "501")
);
const past601 = events.find(
  (one) => one.payload.event_id === idOf("past-broadcast", "601")
);
check(
  "on-live: event_id, account, a live stream item",
  live501?.event === "twitch::on-live" &&
    live501.payload.account === LABEL &&
    live501.payload.item.id === "501" &&
    live501.payload.item.kind === "stream" &&
    live501.payload.item.live === true
);
check(
  "on-past-broadcast: event_id, account, a video item dated when it ended",
  past601?.event === "twitch::on-past-broadcast" &&
    past601.payload.account === LABEL &&
    past601.payload.item.id === "601" &&
    past601.payload.item.kind === "video" &&
    past601.payload.item.live !== true
);

// ── 4a. The twitch worker restarted ──
await stop(twitch);
log("twitch worker stopped");
goLive(2, "502");
await waitFor("the stand-in took the change", () => changed >= 4);
let walksBefore = walks;
twitch = start("twitch", here("../src/index.ts"));
twitchStarted = Date.now();
await waitFor(
  "the restarted worker's first tick looked",
  () => walks > walksBefore,
  45_000
);
await waitFor("on-live for 502, made while the worker was away", () =>
  got(idOf("live", "502"))
);
await endOver("502", "602");
await waitFor("the stand-in took the change", () => changed >= 5);
await look("502 over as 602");
await waitFor("on-past-broadcast for 602, after a worker restart", () =>
  got(idOf("past-broadcast", "602"))
);

// ── 4b. The subscriber restarted ──
await stop(subscriber);
log("subscriber stopped");
goLive(3, "503");
await waitFor("the stand-in took the change", () => changed >= 6);
const walksWhileAway = walks;
subscriber = start("subscriber", here("./subscriber.ts"));
await waitFor("the subscriber observes again", () => observing >= 2);
check("no walk while nobody observed", walks === walksWhileAway);
await look("503, made while the subscriber was away");
await waitFor("on-live for 503, after a subscriber restart", () =>
  got(idOf("live", "503"))
);
goLive(1, "504");
await waitFor("the stand-in took the change", () => changed >= 7);
await look("504 live");
await waitFor("on-live for 504, after a subscriber restart", () =>
  got(idOf("live", "504"))
);

// ── 4c. The engine restarted ──
const { ENGINE_START, ENGINE_STOP } = process.env;
if (ENGINE_STOP !== undefined && ENGINE_START !== undefined) {
  const engineEnv = localEngineEnvironment(process.env);
  log("engine stopping");
  execSync(ENGINE_STOP, { cwd: root, env: engineEnv, stdio: "inherit" });
  await endOver("503", "603");
  await waitFor("the stand-in took the change", () => changed >= 8);
  execSync(ENGINE_START, { cwd: root, env: engineEnv, stdio: "inherit" });
  const env = readFileSync(`${root}.env`, "utf-8");
  const now = /^III_URL=(?<at>\S+)$/mu.exec(env)?.groups?.at ?? url;
  log(`engine started again at ${now === url ? "the same" : "a new"} address`);
  if (now !== url) {
    // Every process here holds the old address: each starts again on the new one. The stand-in
    // is told its story again, the same Twitch at the same times.
    url = now;
    await Promise.all([stop(twitch), stop(subscriber), stop(standIn)]);
    void driver.shutdown();
    driver = registerWorker(url, { workerName: "twitch-events-proof" });
    const changedBefore = changed;
    standIn = start("stand-in", here("./stand-in.ts"));
    for (const line of story) {
      standIn.stdin?.write(`${line}\n`);
    }
    await waitFor(
      "the stand-in took its story again",
      () => changed - changedBefore === story.length
    );
    walksBefore = walks;
    twitch = start("twitch", here("../src/index.ts"));
    twitchStarted = Date.now();
    subscriber = start("subscriber", here("./subscriber.ts"));
    await waitFor("the subscriber observes again", () => observing >= 3);
  }
  await look("603, made while the engine was away");
  await waitFor(
    "on-past-broadcast for 603 after an engine restart",
    () => got(idOf("past-broadcast", "603")),
    60_000
  );
  goLive(2, "505");
  await waitFor("the stand-in took the change", () => changed >= 9);
  await look("505 live");
  await waitFor("on-live for 505 after an engine restart", () =>
    got(idOf("live", "505"))
  );
} else {
  log("skipped the engine restart: ENGINE_STOP and ENGINE_START are not set");
}

// ── 5. A raise that fails every time ends in gave_up, once ──
await stop(twitch);
log("twitch worker stopped");
const sink = start("raise-sink", here("./raise-sink.ts"));
await waitFor("the sink holds twitch::on-live", () => sinkReady);
walksBefore = walks;
twitch = start("twitch", here("../src/index.ts"));
twitchStarted = Date.now();
await waitFor(
  "the restarted worker's first tick looked",
  () => walks > walksBefore,
  45_000
);
const lost = idOf("live", "506");
const changedNow = changed;
goLive(4, "506");
await waitFor("the stand-in took the change", () => changed > changedNow);
const tried: (typeof PollOutput.Type)[] = [];
for (let n = 0; n < 4; n += 1) {
  // oxlint-disable-next-line no-await-in-loop -- one look after another, each from the last's records.
  const one = await look(`506 into the sink, ${n + 1}`);
  tried.push(one);
  if ((one.gave_up ?? []).includes(lost)) {
    break;
  }
}
const gaveUpAt = tried.findIndex((one) => (one.gave_up ?? []).includes(lost));
check(
  `a look said gave_up for ${lost} after ${held} tries in the sink`,
  gaveUpAt !== -1 && held === 2
);
check(
  "the looks before it said raise_failed",
  tried
    .slice(0, Math.max(0, gaveUpAt))
    .every((one) => (one.codes ?? []).includes("raise_failed"))
);
const after = await look("after gave_up");
check(
  "the next look neither tries it nor says gave_up again",
  !(after.gave_up ?? []).includes(lost) && after.emitted === 0 && held === 2
);
await stop(sink);
log("sink stopped");
goLive(3, "507");
await waitFor("the stand-in took the change", () => changed > changedNow + 1);
// The engine routed the id to the sink, which registered it first, and drops the id when the sink
// leaves, though the worker registered it too: a raise is refused (function_not_found), which
// never landed, so 507 stays due and costs no try. The worker registers it again when it starts.
const refused = await look("507 live, the sink gone");
check(
  "with the sink gone the engine refuses the raise, and 507 stays due",
  (refused.codes ?? []).includes("raise_refused") && !got(idOf("live", "507"))
);
await stop(twitch);
walksBefore = walks;
twitch = start("twitch", here("../src/index.ts"));
twitchStarted = Date.now();
await waitFor(
  "the restarted worker's first tick looked",
  () => walks > walksBefore,
  45_000
);
await waitFor("on-live for 507 once the worker registered it again", () =>
  got(idOf("live", "507"))
);
const last = await look("the last");
check(
  "the look after it raises nothing more",
  last.emitted === 0 && (last.codes ?? []).length === 0
);
check("507 received once", times(idOf("live", "507")) === 1);
check(`nothing for ${lost}, given up`, !got(lost));
check(
  `gave_up for ${lost} said by one look`,
  looks.filter((one) => (one.gave_up ?? []).includes(lost)).length === 1
);

// ── What every event carried, and how often ──
check(
  "no event carries the person's Twitch login, user id or an email",
  raw.every((line) => PERSON.every((word) => !line.includes(word)))
);
check(
  "every event_id is twitch:<label>:<kind>:<Twitch id>",
  events.every(
    ({ event, payload }) =>
      payload.event_id ===
      idOf(
        event === "twitch::on-live" ? "live" : "past-broadcast",
        payload.item.id
      )
  )
);
const ids = events.map((one) => one.payload.event_id);
check("no event_id received twice", new Set(ids).size === ids.length);
log(`${events.length} events, ${new Set(ids).size} distinct: ${ids.join(" ")}`);

await Promise.all([stop(subscriber), stop(twitch), stop(standIn)]);
await driver.shutdown();
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
