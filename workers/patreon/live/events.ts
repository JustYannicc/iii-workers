// Proof of patreon::on-membership on a scratch engine (III_URL), against a stand-in for connect and
// Patreon (stand-in.ts, which registers as `connect`: never point this at an engine where the real
// connect runs). A subscriber that knows only the event's id must receive each change once, with
// the documented id and payload and nothing private: while it observes, across a restart of the
// patreon worker, across a restart of the subscriber and, with ENGINE_STOP and ENGINE_START set to
// shell commands, across a restart of the engine. Then a raise that fails every time (raise-sink.ts,
// a loopback proxy between the worker and the engine, drops the engine's invocation of the event,
// so the raise times out) must end in one gave_up, and a change after the sink is gone must go out.
// Looks are driven by calling patreon::on-membership::poll; the clock is set to a day.
//
//   III_URL=ws://127.0.0.1:<port> node workers/patreon/live/events.ts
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
const envFile = here("../../../.env");
const POLL = "patreon::on-membership::poll";
const RESET = "patreon::on-membership::poll::reset";
const ATTEMPTS = 2;
// Longer than a look may take (two minutes), so a look's answer is never given up on here.
const LOOK_WAIT = 150_000;
const ID =
  /^patreon:work:membership:(?<membership>m\d+):(?<change>started|ended|changed|lapsing):[0-9a-f]{8}\.\d+$/u;
const FIELDS = new Set([
  "at",
  "change",
  "changed",
  "event_id",
  "membership_id",
  "patron_status",
]);
// What the stand-in's answers hold and no event may: a name, an email, a user id, campaigns, tiers.
const PRIVATE = [
  "Private",
  "example.com",
  "u-private",
  "c-m",
  "creator",
  "t1",
  "t2",
];

let url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const failures: string[] = [];
const Received = Schema.Struct({
  at: Schema.String,
  change: Schema.String,
  changed: Schema.optionalKey(Schema.Array(Schema.String)),
  event_id: Schema.String,
  membership_id: Schema.String,
  patron_status: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type ReceivedEvent = typeof Received.Type;
const received = Schema.decodeUnknownSync(Schema.fromJsonString(Received));
const keysOf = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
);
const Look = Schema.Struct({
  codes: Schema.optionalKey(Schema.Array(Schema.String)),
  emitted: Schema.Int,
  gave_up: Schema.optionalKey(Schema.Array(Schema.String)),
  said: Schema.optionalKey(Schema.Array(Schema.String)),
  // The worker looks per key (one, ""): a key's look says why it was skipped.
  looks: Schema.optionalKey(
    Schema.Array(Schema.Struct({ skipped: Schema.optionalKey(Schema.String) }))
  ),
  skipped: Schema.optionalKey(Schema.String),
});

type LookAnswer = typeof Look.Type;
/** Why a look did not run: the poll's own reason, or its one key's. */
const skippedOf = (answer: LookAnswer) =>
  answer.skipped ?? answer.looks?.[0]?.skipped;
// A field named for an amount, an email or a name; `changed` may say "amount", as a value.
const PRIVATE_KEY = /"\w*(?:amount|cents|email|name)\w*":/u;
const UrlLine = /^III_URL=(?<url>\S+)$/mu;

const events: ReceivedEvent[] = [];
const raw: string[] = [];
let identities = 0;
let observing = 0;
let sinkTook = 0;
let standingIn = false;
let proxyUrl: string | undefined;
const changedAt = new Set<string>();
const t0 = Date.now();
const log = (line: string) => {
  console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${line}`);
};

const children = new Set<ChildProcess>();
const stopAll = () => {
  for (const child of children) {
    child.kill("SIGTERM");
  }
};
process.on("exit", stopAll);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopAll();
    process.exit(1);
  });
}

const onLine = (name: string, line: string) => {
  if (line.startsWith("EVENT ")) {
    const json = line.slice(6);
    raw.push(json);
    const event = received(json);
    events.push(event);
    log(`subscriber got ${event.event_id}`);
    return;
  }
  if (line.startsWith("identity ")) {
    identities += 1;
  }
  if (line.startsWith("OBSERVING")) {
    observing += 1;
  }
  if (line.startsWith("swallowed ")) {
    sinkTook += 1;
  }
  if (line.startsWith("changed ")) {
    changedAt.add(line.slice(8));
  }
  standingIn ||= line.startsWith("STANDING IN");
  if (line.startsWith("PROXY ")) {
    proxyUrl = line.slice(6);
  }
  if (
    ["changed", "identity", "OBSERV", "STANDING", "PROXY", "swallow"].some(
      (prefix) => line.startsWith(prefix)
    )
  ) {
    log(`${name}: ${line}`);
  }
};

const start = (name: string, file: string, through = url) => {
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, III_URL: through },
    stdio: ["pipe", "pipe", "pipe"],
  });
  children.add(child);
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    for (const line of chunk.split("\n")) {
      onLine(name, line);
    }
  });
  child.stderr.resume();
  return child;
};

const stop = async (child: ChildProcess) => {
  children.delete(child);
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

const matching = (membership: string, change: string) =>
  events.filter(
    (event) => event.membership_id === membership && event.change === change
  );

let driver = registerWorker(url, { workerName: "patreon-events-proof" });

type Scalar = string | number | boolean;
/** What the proof sends: ids, keys and the settings, never anything nested deeper. */
type CallInput = Readonly<
  Record<string, Scalar | Readonly<Record<string, Scalar>>>
>;

/** Calls `id` until it answers, one try a second, for a function that may not be served yet. */
const callUntil = async <A>(
  id: string,
  payload: CallInput,
  schema: Schema.Codec<A, unknown>,
  tries = 60
): Promise<A> => {
  try {
    const answer: unknown = await driver.call({
      function_id: id,
      payload,
      timeoutMs: LOOK_WAIT,
    });
    return Schema.decodeUnknownSync(schema)(answer);
  } catch (error) {
    if (tries <= 1) {
      throw error;
    }
    await sleep(1000);
    return await callUntil(id, payload, schema, tries - 1);
  }
};
const Anything = Schema.Unknown;

const settings = (poll: number) => ({
  account: "",
  former_are_subscriptions: false,
  lapse_days: 3,
  max_due: 1000,
  poll_minutes: poll,
  raise_attempts: ATTEMPTS,
  raises_per_look: 25,
  tiers: true,
  tiers_seconds: 8,
});

// A look skipped because another is running, or before the worker heard of the observer, is
// asked again: the proof wants a look that ran.
const AGAIN = new Set([
  "already polling",
  "another copy is looking",
  "nobody observes",
]);
const look = async (why: string, tries = 60): Promise<LookAnswer> => {
  const answer = await callUntil(POLL, {}, Look);
  const skipped = skippedOf(answer);
  if (skipped !== undefined && AGAIN.has(skipped) && tries > 1) {
    await sleep(1000);
    return await look(why, tries - 1);
  }
  const codes =
    answer.codes === undefined ? "" : ` [${answer.codes.join(" ")}]`;
  const gaveUp =
    answer.gave_up === undefined ? "" : ` gave_up ${answer.gave_up.join(" ")}`;
  const skippedLine = skipped === undefined ? "" : ` skipped: ${skipped}`;
  log(
    `look (${why}): emitted ${answer.emitted}${codes}${gaveUp}${skippedLine}`
  );
  return answer;
};

/** One change at the stand-in, a look, and the event it must raise, once, with its payload. */
const changeArrives = async (
  verb: string,
  membership: string,
  expect: {
    readonly change: string;
    readonly changed?: string;
    readonly status?: string;
  },
  why: string
) => {
  tell(`${verb} ${membership}`);
  await waitFor(`the stand-in took ${verb} ${membership}`, () =>
    changedAt.has(`${verb} ${membership}`)
  );
  await look(why);
  await waitFor(`${membership} ${expect.change} arrived (${why})`, () =>
    matching(membership, expect.change).some(
      (event) =>
        expect.changed === undefined ||
        event.changed?.includes(expect.changed) === true
    )
  );
  // A second copy would come with the first: wait a moment for one.
  await sleep(2000);
  const got = matching(membership, expect.change).filter(
    (event) =>
      expect.changed === undefined ||
      event.changed?.includes(expect.changed) === true
  );
  check(
    `${membership} ${expect.change} arrived exactly once`,
    got.length === 1
  );
  const [event] = got;
  if (event !== undefined) {
    const status =
      expect.status === undefined || event.patron_status === expect.status;
    const changed =
      expect.changed === undefined
        ? event.changed === undefined
        : event.changed?.join(",") === expect.changed;
    check(
      `${membership} ${expect.change} carries the documented payload${expect.status === undefined ? "" : ` (patron_status ${expect.status})`}${expect.changed === undefined ? "" : ` (changed ${expect.changed})`}`,
      status && changed
    );
  }
};

let standIn = start("stand-in", here("./stand-in.ts"));
// Every line the stand-in was told, to tell a new one the same.
const told: string[] = [];
const tell = (line: string) => {
  told.push(line);
  standIn.stdin?.write(`${line}\n`);
};

log(`scratch engine ${url}`);
await waitFor("the stand-in for connect and Patreon is up", () => standingIn);

let patreon = start("patreon", here("../src/index.ts"));
await callUntil(
  "configuration::set",
  { id: "patreon", value: settings(1440) },
  Anything
);
log(
  `settings: poll_minutes 1440 (looks come from calls), raise_attempts ${ATTEMPTS}`
);
// What an earlier run left behind belongs to another stand-in: start from nothing.
await callUntil(RESET, {}, Anything);
log("cleared what an earlier run left");
// A membership from before the first look: it must never be raised.
tell("add m1");
// The worker's clock looks 10 s after it starts: let that tick pass while nobody observes.
await sleep(12_000);
const beforeFirst = identities;

// 1. A subscriber observes.
let subscriber = start("subscriber", here("./subscriber.ts"));
await waitFor(
  "1. the subscriber observes patreon::on-membership",
  () => observing >= 1
);

// 2. The first look is a starting point and raises nothing.
const first = await look("first");
check(
  "2. the first look is a starting point (starting_point, one request to Patreon)",
  first.codes?.includes("starting_point") === true &&
    identities === beforeFirst + 1
);
await sleep(3000);
check(
  "2. the first look raised nothing",
  first.emitted === 0 && events.length === 0
);

// 3. One change, one event each.
await changeArrives(
  "add",
  "m2",
  { change: "started", status: "active_patron" },
  "3. new membership"
);
await changeArrives(
  "tier",
  "m2",
  { change: "changed", changed: "tier", status: "active_patron" },
  "3. tier change"
);
await changeArrives(
  "end",
  "m1",
  { change: "ended", status: "former_patron" },
  "3. cancellation"
);
check(
  "3. m1, from before the first look, never started",
  matching("m1", "started").length === 0
);

// 4a. The patreon worker restarts.
await stop(patreon);
log("patreon worker stopped");
patreon = start("patreon", here("../src/index.ts"));
await changeArrives(
  "amount",
  "m2",
  { change: "changed", changed: "amount", status: "active_patron" },
  "4. after a worker restart"
);

// 4b. The subscriber restarts; while nobody observes, a look asks Patreon nothing.
await stop(subscriber);
log("subscriber stopped");
const alone = async (tries = 20): Promise<string> => {
  const answer = await callUntil(POLL, {}, Look);
  if (skippedOf(answer) !== "nobody observes" && tries > 1) {
    await sleep(1000);
    return await alone(tries - 1);
  }
  return skippedOf(answer) ?? "it ran";
};
const before = identities;
const skippedAlone = await alone();
check(
  `4. a look while nobody observes asks Patreon nothing (${skippedAlone})`,
  skippedAlone === "nobody observes" && identities === before
);
subscriber = start("subscriber", here("./subscriber.ts"));
await waitFor("the subscriber observes again", () => observing >= 2);
await changeArrives(
  "add",
  "m3",
  { change: "started", status: "active_patron" },
  "4. after a subscriber restart"
);

// 4c. The engine restarts.
const { ENGINE_START, ENGINE_STOP } = process.env;
if (ENGINE_STOP !== undefined && ENGINE_START !== undefined) {
  const engineEnv = localEngineEnvironment(process.env);
  log("engine stopping");
  execSync(ENGINE_STOP, { env: engineEnv, stdio: "inherit" });
  execSync(ENGINE_START, { env: engineEnv, stdio: "inherit" });
  const now = UrlLine.exec(readFileSync(envFile, "utf-8"))?.groups?.url;
  log(`engine started again at ${now ?? "an address .env does not say"}`);
  if (now !== undefined && now !== url) {
    // The scratch engine came back on another port: each process starts again on it, the
    // stand-in told every line again, so it answers as before.
    log("the engine is on another port: starting every process again on it");
    url = now;
    await Promise.all([stop(subscriber), stop(patreon), stop(standIn)]);
    await driver.shutdown();
    driver = registerWorker(url, { workerName: "patreon-events-proof" });
    standingIn = false;
    standIn = start("stand-in", here("./stand-in.ts"));
    await waitFor("the stand-in is up again", () => standingIn);
    for (const line of told) {
      standIn.stdin?.write(`${line}\n`);
    }
    patreon = start("patreon", here("../src/index.ts"));
    subscriber = start("subscriber", here("./subscriber.ts"));
    await waitFor("the subscriber observes again", () => observing >= 3);
  }
  // Settings kept in the engine's state survive it; set them again in case they did not.
  await callUntil(
    "configuration::set",
    { id: "patreon", value: settings(1440) },
    Anything
  );
  await changeArrives(
    "end",
    "m2",
    { change: "ended", status: "former_patron" },
    "4. after an engine restart"
  );
} else {
  log("skipped the engine restart: ENGINE_STOP and ENGINE_START are not set");
}

// 5. A raise that fails every time ends in gave_up, once: the worker connects through the sink,
// which drops the engine's invocation of the event on it, so each raise times out (TIMEOUT, after
// the SDK's 30 s), a try that may have landed.
await stop(patreon);
log("patreon worker stopped");
const sink = start("raise-sink", here("./raise-sink.ts"));
await waitFor("5. the sink listens on loopback", () => proxyUrl !== undefined);
sink.stdin?.write("swallow on\n");
patreon = start("patreon", here("../src/index.ts"), proxyUrl);
log("patreon worker started through the sink");
// Its clock looks 10 s after it starts, with nothing changed: let that look pass.
await sleep(12_000);
const tickLooks = identities;
tell("add m9");
await waitFor("the stand-in took add m9", () => changedAt.has("add m9"));
const looks: LookAnswer[] = [];
const tryToGiveUp = async (left: number): Promise<void> => {
  const answer = await look(`5. raise into the sink, look ${looks.length + 1}`);
  looks.push(answer);
  if ((answer.gave_up ?? []).length === 0 && left > 1) {
    await tryToGiveUp(left - 1);
  }
};
await tryToGiveUp(ATTEMPTS + 2);
const giving = looks.findIndex((each) => (each.gave_up ?? []).length > 0);
const gaveUp = giving === -1 ? undefined : looks[giving];
const givenUp = gaveUp?.gave_up ?? [];
const id = givenUp[0] ?? "";
const failedTries = looks.filter(
  (each) => each.codes?.includes("raise_failed") === true
).length;
check(
  `5. ${ATTEMPTS} looks tried the raise and failed (raise_failed; the sink dropped ${sinkTook} invocations)`,
  failedTries === ATTEMPTS && sinkTook === ATTEMPTS
);
check(
  `5. look ${giving + 1} said gave_up once, with m9's id: ${id}`,
  giving === ATTEMPTS &&
    givenUp.length === 1 &&
    ID.exec(id)?.groups?.membership === "m9"
);
const after: LookAnswer[] = [
  await look("5. after giving up, 1"),
  await look("5. after giving up, 2"),
];
check(
  "5. later looks neither raise it nor say it again",
  after.every(
    (each) =>
      each.emitted === 0 &&
      each.gave_up === undefined &&
      each.codes?.includes("raise_failed") !== true
  ) && sinkTook === ATTEMPTS
);
check(
  `5. only the proof's looks asked Patreon (${identities - tickLooks} requests for ${looks.length + after.length} looks)`,
  identities - tickLooks === looks.length + after.length
);
check(
  "5. the subscriber got no m9 event",
  matching("m9", "started").length === 0
);

// The sink gone, a new change goes out.
await stop(patreon);
await stop(sink);
log("sink stopped; the patreon worker starts again on the engine itself");
patreon = start("patreon", here("../src/index.ts"));
await changeArrives(
  "add",
  "m10",
  { change: "started", status: "active_patron" },
  "5. after the sink is gone"
);

// The run as a whole.
const ids = events.map((event) => event.event_id);
check(
  `no event_id received twice (${events.length} events, ${new Set(ids).size} distinct)`,
  new Set(ids).size === ids.length
);
const wellFormed = events.every((event, index) => {
  const groups = ID.exec(event.event_id)?.groups;
  const fields = Object.keys(keysOf(raw[index] ?? "{}"));
  return (
    groups?.membership === event.membership_id &&
    groups.change === event.change &&
    !Number.isNaN(Date.parse(event.at)) &&
    fields.every((field) => FIELDS.has(field))
  );
});
check(
  "every event_id is patreon:work:membership:<id>:<change>:<epoch>.<counter>, with only the documented fields",
  wellFormed
);
check(
  "no event carries private content (no amount, email, user id, name, creator or tier)",
  raw.every((json) => PRIVATE.every((word) => !json.includes(word))) &&
    raw.every((json) => !PRIVATE_KEY.test(json))
);
log(
  `events: ${events.map((event) => `${event.membership_id}:${event.change}${event.changed === undefined ? "" : `(${event.changed.join(",")})`}`).join(" ")}`
);

await Promise.all([stop(subscriber), stop(patreon), stop(standIn)]);
await driver.shutdown();
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
