// Proof of the file event on a scratch engine (III_URL): the worker as it runs, against the
// stand-in for connect and Drive (packages/google-suite/live/stand-in.ts), and a subscriber that
// knows only the event's id. Files are made and changed through the worker's own functions, and one
// is deleted for good in the stand-in, since the worker's function asks a person first. Each
// change must arrive once, also one from around a restart of the worker, many saves in a moment
// must not become as many events, and no file's name may reach an event or the engine's logs.
//
//   pnpm engine
//   pnpm exec node --env-file=.env --import ./scripts/engine-check.ts workers/google-drive/live/events.ts
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { registerWorker } from "iii-sdk";

import { FileChanged } from "../src/contracts.ts";

const url = process.env.III_URL;
if (url === undefined) {
  throw new Error("Set III_URL to a scratch engine.");
}
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const NAME = "words nobody else may read";
const POLL = "google-drive::on-file-changed::poll";
const failures: string[] = [];
const readLine = Schema.decodeUnknownSync(Schema.fromJsonString(FileChanged));
const got: FileChanged[] = [];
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
        log(`${event.kind} ${event.event_id}`);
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

const driver = registerWorker(url, { workerName: "file-events-proof" });
const ask = async (function_id: string, payload: Schema.JsonObject) => {
  const answer: unknown = await driver.call({ function_id, payload });
  return answer;
};
/** A call that may come before its worker is up. */
const askOnceUp = async (function_id: string, payload: Schema.JsonObject) => {
  let why = "";
  for (let tries = 0; tries < 80; tries += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one try after another until it answers.
      return await ask(function_id, payload);
    } catch (error) {
      why = String(error);
      // oxlint-disable-next-line no-await-in-loop -- one try after another until it answers.
      await sleep(250);
    }
  }
  throw new Error(`${function_id} never answered: ${why}`);
};
const readMade = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }));
const make = async (account: string, type: "document" | "folder") =>
  readMade(
    await ask("google-drive::files::create", { account, name: NAME, type })
  ).id;
const update = async (
  id: string,
  change: { readonly name?: string; readonly trashed?: boolean }
) => {
  await ask("google-drive::files::update", { account: "work", id, ...change });
};
/** Deletes a file for good as someone does in Drive itself: the worker's own function asks a person. */
const deleteInDrive = async (file_id: string) => {
  await ask("connect::request", {
    account: "work",
    method: "DELETE",
    params: { file_id },
    path: "/drive/v3/files/{file_id}",
    service: "google-drive",
  });
};
const has = (kind: FileChanged["kind"], id: string, account = "work") =>
  got.some(
    (event) =>
      event.kind === kind && event.file_id === id && event.account === account
  );
/** Has the worker look now; again while its own clock is at it, whose look may have begun before. */
const lookNow = async () => {
  let answer = JSON.stringify(await askOnceUp(POLL, {}));
  for (let tries = 0; answer.includes('"skipped"') && tries < 80; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one look after another until one is ours.
    await sleep(100);
    // oxlint-disable-next-line no-await-in-loop -- one look after another until one is ours.
    answer = JSON.stringify(await ask(POLL, {}));
  }
};
/** Has the worker look now, then waits for what must arrive. */
const arrives = async (what: string, done: () => boolean) => {
  await lookNow();
  await waitFor(what, done);
};

const standIn = start(here("../../../packages/google-suite/live/stand-in.ts"), [
  here("./fake.ts"),
]);
let drive = start(here("../src/index.ts"));
const subscriber = start(here("./subscriber.ts"));
try {
  await askOnceUp("configuration::set", {
    id: "google-drive",
    value: { pollSeconds: 10 },
  });
  await askOnceUp("google-drive::about::get", { account: "work" });
  // This engine may remember an earlier run, and the stand-in gives the same file ids each time.
  await askOnceUp(`${POLL}::reset`, { key: "work" });
  await askOnceUp(`${POLL}::reset`, { key: "personal" });
  // Where now is, in both Drives: what was there before is no event.
  await lookNow();

  const doc = await make("work", "document");
  const folder = await make("personal", "folder");
  await arrives("a Doc made in one account arrives as created", () =>
    has("created", doc)
  );
  await waitFor("a folder made in the other account arrives, and says so", () =>
    got.some(
      ({ file_id, mime_type }) =>
        file_id === folder && mime_type?.endsWith(".folder") === true
    )
  );
  for (let save = 0; save < 20; save += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one save after another, as a person writes.
    await update(doc, { name: `${NAME} ${save}` });
  }
  await arrives("saves arrive as a change", () => has("changed", doc));
  const saves = got.filter(({ kind }) => kind === "changed").length;
  check(`20 saves in a moment are ${saves} events, not 20`, saves <= 3);
  await update(doc, { trashed: true });
  await arrives("a file trashed arrives", () => has("trashed", doc));
  await update(doc, { trashed: false });
  await arrives("a file brought back arrives", () => has("restored", doc));
  await deleteInDrive(doc);
  await arrives("a file deleted for good arrives as removed", () =>
    has("removed", doc)
  );

  // The worker away: what it had not reported is reported once it is back, by its own clock.
  const away = await make("work", "document");
  await stop(drive);
  drive = start(here("../src/index.ts"));
  await waitFor("a file made around a restart arrives after it", () =>
    has("created", away)
  );

  const ids = got.map(({ event_id }) => event_id);
  check("each change arrived once", new Set(ids).size === ids.length);
  check(
    "nothing from before the first look",
    got.every(({ file_id }) => file_id.startsWith("1New"))
  );
  check("no event holds a file's name", !raw.join("\n").includes(NAME));
  const logs = JSON.stringify(await ask("engine::logs::list", { limit: 1000 }));
  check(
    "the logs know the event",
    logs.includes("google-drive::on-file-changed")
  );
  check("the logs hold no file's name", !logs.includes(NAME));
} finally {
  await Promise.all([stop(subscriber), stop(drive), stop(standIn)]);
  await driver.shutdown();
}
if (failures.length > 0) {
  console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("all held");
