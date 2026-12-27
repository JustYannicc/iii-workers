// Proof of the event on a scratch engine (III_URL): the worker as it runs, against a stand-in for
// connect and two people's Zendesk (stand-in.ts), and a subscriber that knows only the event's id.
// Off, as the event is until a person turns it on, the subscriber is refused and Zendesk is asked
// nothing. On, each change of a ticket must arrive once, also what happened while the worker was
// stopped, with no word of a ticket in an event, the engine's logs or what the worker keeps. Off
// again, the subscriber is dropped, nothing more is asked, and nothing stays kept.
//
//   pnpm engine
//   pnpm exec node --env-file=.env --import ./scripts/engine-check.ts workers/zendesk/live/events.ts
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { WORDS } from "../tests/fake-tickets.ts";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const POLL = "zendesk::on-ticket-changed::poll";
const failures: string[] = [];
const eventIn = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      account: Schema.String,
      event_id: Schema.String,
      kind: Schema.String,
      ticket_id: Schema.Int,
    })
  )
);
const got: ReturnType<typeof eventIn>[] = [];
const raw: string[] = [];
const done: string[] = [];
const states: string[] = [];
let asked = 0;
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
      } else if (line.startsWith("STATE ")) {
        states.push(line.slice("STATE ".length));
        log(line);
      } else if (line === "ASKED") {
        asked += 1;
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

const driver = registerWorker(url, { workerName: "zendesk-events-proof" });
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
const standIn = start("./stand-in.ts");
/** Makes something happen in an account's Zendesk, and answers the ticket's id. */
const happens = async (account: string, what: string, about = "") => {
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
      String(event.ticket_id) === id
  ).length;

/** Longer than a change is left to the next look for being just made. */
const settled = async () => {
  await sleep(3500);
};

/** Turns the event on or off, as a person does in the console. */
const turn = async (reportTicketChanges: boolean) => {
  await askUntil(
    "configuration::set",
    { id: "zendesk", value: { reportTicketChanges } },
    () => true
  );
  log(`turned ${reportTicketChanges ? "on" : "off"}`);
};
const REFUSED = "SWITCHED_OFF Zendesk ticket events are off until";
/** The subscriber's newest state starts like this. */
const becomes = async (state: string) =>
  await until(() => states.at(-1)?.startsWith(state) === true, 20);
const isAnythingKept = async () => {
  const all = await Promise.all(
    ["changes", "changes-looking"].map(
      async (scope) => await ask("state::list_keys", { scope })
    )
  );
  return JSON.stringify(all).includes("zendesk::");
};

let zendesk = start("../src/index.ts");
let subscriber = start("./subscriber.ts");
try {
  // Off. An earlier run on this engine may have left it on.
  await turn(false);
  // Longer than the worker's clock takes to its first check.
  await sleep(11_000);
  await askUntil(POLL, {}, () => true);
  check("off: the subscriber is refused, with why", await becomes("1 error"));
  check("and told so", states.at(-1)?.includes(REFUSED) === true);
  check("off: Zendesk is asked nothing", asked === 0);

  await turn(true);
  await sleep(3000);
  check(
    "on: who was refused is not taken back",
    states.at(-1)?.startsWith("1 error") === true
  );
  subscriber.stdin.write("again\n");
  check("on: observing again is", await becomes("2 active"));

  // Before the first look: one that came just now, and forty from before in each account.
  const before = await happens("work", "create");
  await settled();
  await look();

  const made = await happens("work", "create");
  const other = await happens("home", "create");
  await settled();
  await look();
  await happens("work", "solved", made);
  await happens("work", "pending", before);
  await settled();
  await look();

  // The worker away: what happens meanwhile is reported once it is back, by its own clock, to the
  // subscriber that was there before.
  await stop(zendesk);
  await happens("work", "open", made);
  const away = await happens("home", "create");
  await happens("home", "closed", other);
  await settled();
  zendesk = start("../src/index.ts");

  const expected: readonly Expected[] = [
    ["work", "created", made],
    ["work", "solved", made],
    ["work", "changed", before],
    ["work", "reopened", made],
    ["home", "created", other],
    ["home", "created", away],
    ["home", "closed", other],
  ];
  await until(() => expected.every((each) => arrived(each) > 0), 60);
  // Time for a second copy to come, were there one: two more looks.
  await look();
  await look();
  for (const each of expected) {
    check(`${each.join(" ")} arrived once`, arrived(each) === 1);
  }
  check("and nothing else did", got.length === expected.length);
  check(
    "the restart refused nobody",
    !states.some((state) => state.startsWith("2 error"))
  );
  const cursors = JSON.stringify(
    await ask("state::list", { scope: "changes" })
  );
  check("a cursor is kept", cursors.includes("whose"));
  check("what is kept holds no word", !cursors.includes(WORDS));

  await turn(false);
  check("off again: the subscriber is dropped", await becomes("2 error"));
  check("and told why", states.at(-1)?.includes(REFUSED) === true);
  await sleep(1000);
  check("nothing stays kept", !(await isAnythingKept()));
  asked = 0;
  await happens("work", "create");
  await settled();
  await askUntil(POLL, {}, () => true);
  // A new subscriber is refused as well, and the clock's next check would have come by then.
  await stop(subscriber);
  subscriber = start("./subscriber.ts");
  check("a new subscriber is refused", await becomes("1 error"));
  await sleep(11_000);
  check("Zendesk is asked nothing more", asked === 0);
  check("and no event comes", got.length === expected.length);
  check("still nothing is kept", !(await isAnythingKept()));

  check("no event holds a word", !raw.join("\n").includes(WORDS));
  const logs = JSON.stringify(await ask("engine::logs::list", { limit: 1000 }));
  check("the logs know the event", logs.includes("on-ticket-changed"));
  check("the logs hold no word", !logs.includes(WORDS));
} finally {
  await Promise.all([stop(subscriber), stop(zendesk), stop(standIn)]);
  await driver.shutdown();
}
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
