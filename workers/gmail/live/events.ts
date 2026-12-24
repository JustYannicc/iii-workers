// Proof of the mail events on a scratch engine (III_URL): the worker as it runs, against the
// stand-in for connect and Gmail (packages/google-suite/live/stand-in.ts), and a subscriber that
// knows only the events' ids. Mail is put in and changed through the worker's own functions. Each
// change must arrive once, also what happened while the worker was stopped, and no word of a message
// may reach an event or the engine's logs.
//
//   pnpm engine --with cron
//   pnpm exec node --env-file=.env --import ./scripts/engine-check.ts workers/gmail/live/events.ts
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const WORDS = "words nobody else may read";
const failures: string[] = [];
const Line = Schema.fromJsonString(
  Schema.Struct({
    event: Schema.String,
    input: Schema.Struct({
      account: Schema.String,
      at: Schema.optionalKey(Schema.String),
      event_id: Schema.String,
      labels_added: Schema.optionalKey(Schema.Array(Schema.String)),
      labels_removed: Schema.optionalKey(Schema.Array(Schema.String)),
      message_id: Schema.String,
      place: Schema.optionalKey(Schema.String),
    }),
  })
);
const readLine = Schema.decodeUnknownSync(Line);
const got: (typeof Line.Type)[] = [];
const raw: string[] = [];
const t0 = Date.now();
const log = (line: string) => {
  console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${line}`);
};

const start = (file: string, args: readonly string[] = []) => {
  const child = spawn(process.execPath, [file, ...args], {
    env: { ...process.env, III_URL: url },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    for (const line of chunk.split("\n")) {
      if (line.startsWith("EVENT ")) {
        raw.push(line);
        const event = readLine(line.slice(6));
        got.push(event);
        log(`${event.event} ${event.input.event_id}`);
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
const waitFor = async (what: string, done: () => boolean) => {
  const until = Date.now() + 40_000;
  while (!done() && Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop -- polling: each check waits for the one before.
    await sleep(100);
  }
  check(what, done());
};

const driver = registerWorker(url, { workerName: "mail-events-proof" });
const ask = async (function_id: string, payload: Schema.JsonObject) => {
  const answer: unknown = await driver.call({ function_id, payload });
  return answer;
};
/** A call that may come before its worker is up. */
const askOnceUp = async (function_id: string, payload: Schema.JsonObject) => {
  let why = "";
  for (let tries = 0; tries < 40; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another until it answers.
      return await ask(function_id, payload);
    } catch (error) {
      why = String(error);
      // oxlint-disable-next-line no-await-in-loop -- one try after another until it answers.
      await sleep(500);
    }
  }
  throw new Error(`${function_id} never answered: ${why}`);
};
const Put = Schema.Struct({ id: Schema.String });
const arrive = async (account: string, label_ids: readonly string[]) => {
  const message = `From: a@example.com\r\nSubject: ${WORDS}\r\n\r\n${WORDS}`;
  const put = await askOnceUp("gmail::messages::insert", {
    account,
    label_ids,
    raw: Buffer.from(message).toString("base64"),
  });
  return Schema.decodeUnknownSync(Put)(put).id;
};
const looked = async (event: string) => {
  await askOnceUp(`gmail::${event}::poll`, {});
};
const received = (id: string, account: string, place: string) =>
  got.some(
    ({ event, input }) =>
      event === "on-message-received" &&
      input.message_id === id &&
      input.account === account &&
      input.place === place
  );

const standIn = start(here("../../../packages/google-suite/live/stand-in.ts"), [
  here("./fake.ts"),
]);
let gmail = start(here("../src/index.ts"));
const subscriber = start(here("./subscriber.ts"));
try {
  await askOnceUp("configuration::set", {
    id: "gmail",
    value: { pollSeconds: 10 },
  });
  await askOnceUp("gmail::profile::get", { account: "work" });
  // Where now is, in both mailboxes: what was there before is no event.
  await looked("on-message-received");
  await looked("on-message-changed");

  const first = await arrive("work", ["INBOX", "UNREAD"]);
  const spam = await arrive("personal", ["SPAM"]);
  await waitFor("mail in one account's inbox arrives as an event", () =>
    received(first, "work", "inbox")
  );
  await waitFor("spam in the other account arrives, and says so", () =>
    received(spam, "personal", "spam")
  );
  await ask("gmail::messages::modify", {
    account: "work",
    ids: [first],
    read: true,
  });
  await waitFor("a message read arrives as a change", () =>
    got.some(
      ({ event, input }) =>
        event === "on-message-changed" &&
        input.message_id === first &&
        input.labels_removed?.includes("UNREAD") === true
    )
  );

  // The worker away: what arrives meanwhile is reported once it is back.
  const away = await arrive("work", ["INBOX"]);
  await stop(gmail);
  gmail = start(here("../src/index.ts"));
  await waitFor("mail from around a restart arrives after it", () =>
    received(away, "work", "inbox")
  );

  const ids = got.map(({ event, input }) => `${event} ${input.event_id}`);
  check("each change arrived once", new Set(ids).size === ids.length);
  check(
    "nothing from before the first look",
    got.every(({ input }) => input.message_id.startsWith("m-new-"))
  );
  check(
    "each arrival says when",
    got.every(
      ({ event, input }) =>
        event !== "on-message-received" ||
        Math.abs(Date.now() - Date.parse(input.at ?? "")) < 120_000
    )
  );
  check("no event holds a word of a message", !raw.join("\n").includes(WORDS));
  const logs = JSON.stringify(await ask("engine::logs::list", { limit: 1000 }));
  check(
    "the logs know the events",
    logs.includes("gmail::on-message-received")
  );
  check("the logs hold no word of a message", !logs.includes(WORDS));
} finally {
  await Promise.all([stop(subscriber), stop(gmail), stop(standIn)]);
  await driver.shutdown();
}
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
