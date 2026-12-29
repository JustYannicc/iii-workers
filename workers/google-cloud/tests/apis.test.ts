// The needed APIs kept on: by a call, by itself after what may need another one, and quietly once
// everything is on.
import assert from "node:assert/strict";

import { accountChanged, registerService } from "connect/contracts";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { asUnit, call, eventText } from "iii-effect";
import { fire } from "iii-effect-adapters/testing/schedule";
import { test } from "vitest";

import { tick } from "../src/apis-when.ts";
import { ensureApis, lookAgain, statusApis } from "../src/contracts.ts";
import { ensureProject } from "../src/project-apis.ts";
import {
  account,
  CHECK_MINUTES,
  client,
  CLIENT_ID,
  during,
  NUMBER,
  pass,
  settle,
  world,
} from "./google.ts";

const CALENDAR = "calendar-json.googleapis.com";
const GMAIL = "gmail.googleapis.com";
const USAGE = "serviceusage.googleapis.com";
const PROJECT = `/v1/projects/${NUMBER}`;
const READ = `GET ${PROJECT}/services:batchGet`;
const BATCH = `POST ${PROJECT}/services:batchEnable`;
const one = (api: string) => `POST ${PROJECT}/services/${api}:enable`;

const ensure = call(ensureApis, {});
const status = call(statusApis, {});

test("with everything on already, Google is asked once and nothing is sent", async () => {
  const google = world();
  google.its.on = new Set([CALENDAR, GMAIL, USAGE]);
  const { projects } = await google.run(ensure);
  assert.deepEqual(google.asked(), [`work ${READ}`]);
  assert.deepEqual(projects, [
    {
      accounts: [{ account: "work", result: "used" }],
      already_on: [CALENDAR, GMAIL, USAGE],
      checked_at: "1970-01-01T00:00:00.000Z",
      outcome: "all_on",
      project_number: NUMBER,
      read_first: true,
      refused: [],
      switched_on: [],
      switching_on: [],
    },
  ]);
});

test("only what is missing is switched on, and the status then says so without asking Google", async () => {
  const google = world();
  google.its.on.add(GMAIL);
  google.its.services.push("google-drive");
  const [report, after] = await google.run(Effect.all([ensure, status]));
  assert.deepEqual(google.asked(), [
    `work ${READ}`,
    `work ${BATCH} ${CALENDAR} drive.googleapis.com`,
  ]);
  const [project] = report.projects;
  assert.equal(project?.outcome, "all_on");
  assert.deepEqual(project?.already_on, [GMAIL, USAGE]);
  assert.deepEqual(project?.switched_on, [CALENDAR, "drive.googleapis.com"]);
  assert.deepEqual(after, report);
});

test("more than 20 go in batches of 20", async () => {
  const google = world();
  const many = Array.from({ length: 45 }, (_, at) => `api${at}.googleapis.com`);
  const project = await google.run(
    ensureProject(NUMBER, many, [account("work")]).pipe(asUnit("test", {}))
  );
  assert.deepEqual(google.asked(), [
    `work ${READ}`,
    `work ${BATCH} ${many.slice(0, 20).join(" ")}`,
    `work ${BATCH} ${many.slice(20, 40).join(" ")}`,
    `work ${BATCH} ${many.slice(40).join(" ")}`,
  ]);
  assert.deepEqual(project.switched_on, many);
});

test("a batch refused for one API is asked for one by one, and only that API stays off", async () => {
  const google = world();
  google.its.refuses.set(CALENDAR, { code: "NOT_FOUND", status: 404 });
  const { projects } = await google.run(ensure);
  assert.deepEqual(google.asked(), [
    `work ${READ}`,
    `work ${BATCH} ${CALENDAR} ${GMAIL}`,
    `work ${one(CALENDAR)}`,
    `work ${one(GMAIL)}`,
  ]);
  const [project] = projects;
  assert.equal(project?.outcome, "incomplete");
  assert.deepEqual(project?.switched_on, [GMAIL]);
  assert.deepEqual(
    project?.refused.map(({ api, code, status: http }) => [api, code, http]),
    [[CALENDAR, "NOT_FOUND", 404]]
  );
  assert.ok(
    (project?.message ?? "").includes(`${CALENDAR} in project ${NUMBER}`)
  );
});

test("a 403 about one API is told from one about the account, which keeps being used", async () => {
  const google = world();
  google.its.accounts.push(account("other"));
  google.its.refuses.set(CALENDAR, { code: "PERMISSION_DENIED", status: 403 });
  const { projects } = await google.run(ensure);
  assert.deepEqual(google.asked(), [
    // Neither is the default, so by name.
    `other ${READ}`,
    `other ${BATCH} ${CALENDAR} ${GMAIL}`,
    `other ${one(USAGE)}`,
    `other ${one(CALENDAR)}`,
    `other ${one(GMAIL)}`,
  ]);
  assert.deepEqual(projects[0]?.switched_on, [GMAIL]);
  assert.deepEqual(
    projects[0]?.refused.map(({ api }) => api),
    [CALENDAR]
  );
});

test("a batch refused by a spent quota is not asked for again one by one", async () => {
  const google = world();
  google.its.refuses.set(GMAIL, { code: "RESOURCE_EXHAUSTED", status: 429 });
  const { projects } = await google.run(ensure);
  assert.equal(google.sent.length, 2);
  assert.equal(projects[0]?.outcome, "incomplete");
});

test("a batch answered with a redirect may have been switched on, so nothing is asked for again one by one", async () => {
  const google = world();
  google.its.refuses.set(GMAIL, { code: "", status: 302 });
  const { projects } = await google.run(ensure);
  assert.deepEqual(google.asked(), [
    `work ${READ}`,
    `work ${BATCH} ${CALENDAR} ${GMAIL}`,
  ]);
  assert.equal(projects[0]?.outcome, "incomplete");
  assert.match(
    projects[0]?.message ?? "",
    /^Google did not confirm that it switched on /u
  );
});

test("an account without rights is passed over for the next, the default first", async () => {
  const google = world();
  google.its.accounts = [
    account("owner"),
    account("personal", { default: true }),
    account("asleep", { status: "needs_sign_in" }),
    account("mail", { services: ["gmail"] }),
  ];
  google.its.may = ["owner"];
  const { projects } = await google.run(ensure);
  assert.deepEqual(google.asked(), [
    `personal ${READ}`,
    `personal ${BATCH} ${CALENDAR} ${GMAIL} ${USAGE}`,
    `personal ${one(USAGE)}`,
    `owner ${READ}`,
    `owner ${BATCH} ${CALENDAR} ${GMAIL}`,
  ]);
  assert.equal(projects[0]?.outcome, "all_on");
  assert.deepEqual(
    projects[0]?.accounts.map(({ account: name, code, result }) => [
      name,
      result,
      code,
    ]),
    [
      ["personal", "not_allowed", "PERMISSION_DENIED"],
      ["owner", "used", undefined],
    ]
  );
});

test("an account that cannot read which are on asks for all of them, and one without rights is not asked one by one", async () => {
  const google = world();
  google.its.accounts = [
    account("first", { services: ["google-cloud-enable"] }),
    account("second", { services: ["google-cloud-enable"] }),
  ];
  google.its.may = ["second"];
  const { projects } = await google.run(ensure);
  assert.deepEqual(google.asked(), [
    `first ${BATCH} ${CALENDAR} ${GMAIL} ${USAGE}`,
    `first ${one(USAGE)}`,
    `second ${BATCH} ${CALENDAR} ${GMAIL} ${USAGE}`,
  ]);
  assert.equal(projects[0]?.read_first, false);
  assert.equal(projects[0]?.outcome, "all_on");
});

test("a refused read alone does not pass an account over", async () => {
  const google = world();
  google.its.unread = true;
  const { projects } = await google.run(ensure);
  assert.deepEqual(google.asked(), [
    `work ${READ}`,
    `work ${BATCH} ${CALENDAR} ${GMAIL} ${USAGE}`,
  ]);
  assert.equal(projects[0]?.outcome, "all_on");
  assert.equal(projects[0]?.read_first, false);
});

test("with no account that may, the status names the project and says whose account to connect", async () => {
  const none = world();
  none.its.accounts = [];
  const [, without] = await none.run(Effect.all([ensure, status]));
  assert.deepEqual(none.sent, []);
  assert.equal(without.projects[0]?.outcome, "no_account");
  assert.equal(
    without.projects[0]?.message,
    `No connected Google account can change Google Cloud project ${NUMBER}: connect the Google account that owns it, with Google Cloud (enable APIs) turned on.`
  );

  const strangers = world();
  strangers.its.may = [];
  const { projects } = await strangers.run(ensure);
  assert.equal(projects[0]?.outcome, "no_account");
  // Google answers the same where Service Usage is off in the project, so that is said too.
  assert.ok((projects[0]?.message ?? "").includes("Service Usage API"));
});

test("without a Google app or a Google service there is nothing to do, and it says which", async () => {
  const google = world();
  google.its.clients = [client("1-a.apps.googleusercontent.com", "other")];
  const [noApp] = await google.run(Effect.all([ensure]));
  assert.ok((noApp.message ?? "").includes("no Google OAuth app"));
  google.its.clients = [client(CLIENT_ID)];
  google.its.services = ["spotify"];
  const noService = await google.run(ensure);
  assert.ok((noService.message ?? "").includes("No Google service"));
  assert.deepEqual(google.sent, []);
});

test("several apps are looked after each in its own project, and two apps of one project once", async () => {
  const google = world();
  google.its.clients = [
    client(CLIENT_ID),
    client(`${NUMBER}-second.apps.googleusercontent.com`),
    client("99-abc.apps.googleusercontent.com"),
  ];
  const { projects } = await google.run(ensure);
  assert.deepEqual(
    projects.map((row) => row.project_number),
    [NUMBER, "99"]
  );
});

test("an operation is waited for, and one that takes too long is reported as going on", async () => {
  const google = world();
  google.its.reads = 3;
  const { projects } = await google.run(during(10, ensure));
  assert.equal(projects[0]?.outcome, "all_on");
  assert.deepEqual(google.asked().slice(2), [
    "work GET /v1/operations/op-1",
    "work GET /v1/operations/op-1",
    "work GET /v1/operations/op-1",
  ]);

  const slow = world();
  slow.its.reads = 1000;
  const late = await slow.run(during(30, ensure));
  assert.equal(late.projects[0]?.outcome, "switching_on");
  assert.deepEqual(late.projects[0]?.switching_on, [CALENDAR, GMAIL]);
  assert.ok(slow.sent.length < 15);
});

test("two runs at once write once, and both answer what was switched on", async () => {
  const google = world();
  google.its.reads = 2;
  const [first, second] = await google.run(
    during(10, Effect.all([ensure, ensure], { concurrency: "unbounded" }))
  );
  assert.equal(
    google.asked().filter((line) => line.includes("POST")).length,
    1
  );
  assert.deepEqual(first.projects[0]?.switched_on, [CALENDAR, GMAIL]);
  assert.deepEqual(second, first);
});

test("by itself it looks at the start, then only when another API is needed or a day passed", async () => {
  const google = world();
  await google.run(
    Effect.gen(function* aDay() {
      yield* settle;
      // The registrations and the start are gathered into one look.
      yield* call(lookAgain, {});
      yield* call(lookAgain, {});
      yield* pass(6);
      assert.deepEqual(google.asked(), [
        `work ${READ}`,
        `work ${BATCH} ${CALENDAR} ${GMAIL}`,
      ]);
      // Another sign-in, nothing new needed: Google is not asked.
      yield* call(lookAgain, {});
      yield* pass(6);
      assert.equal(google.sent.length, 2);
      // A new Google service appears.
      google.its.services.push("google-meet");
      yield* call(lookAgain, {});
      yield* pass(6);
      assert.deepEqual(google.asked().slice(2), [
        `work ${READ}`,
        `work ${one("meet.googleapis.com")}`,
      ]);
      // A day on, it reads again, and somebody had switched one off.
      yield* TestClock.adjust("24 hours");
      yield* settle;
      google.its.on.delete(GMAIL);
      yield* call(lookAgain, {});
      yield* pass(6);
      assert.deepEqual(google.asked().slice(4), [
        `work ${READ}`,
        `work ${one(GMAIL)}`,
      ]);
    }),
    true
  );
});

test("it hears connect's connected accounts and the registrations of the services in the table", async () => {
  const google = world();
  await google.run(settle, true);
  const heard = google.observed.filter(({ target }) => target === lookAgain.id);
  assert.deepEqual(
    heard.map(({ source }) => source.function_id),
    [accountChanged.id, registerService.id]
  );
  assert.deepEqual(heard[0]?.source.filters, {
    "input.status": { $eq: "connected" },
  });
  assert.ok(JSON.stringify(heard[1]?.source.filters).includes('"youtube"'));
});

test("the schedule asks for a look only when the last is as old as the setting, and the same trouble is said once", async () => {
  const google = world();
  google.its.may = [];
  await google.run(
    Effect.gen(function* ticks() {
      yield* settle;
      yield* pass(6);
      assert.equal(google.sent.length, 3);
      yield* fire(tick, new Date(300_000));
      yield* pass(6);
      assert.equal(google.sent.length, 3);
      yield* TestClock.adjust(`${CHECK_MINUTES} minutes`);
      yield* fire(tick, new Date(3_900_000));
      yield* pass(6);
      assert.equal(google.sent.length, 6);
      // Nobody but the engine runs it.
      const byHand = yield* call(tick.spec, {});
      assert.equal(byHand.ran, false);
    }),
    true
  );
  assert.equal(
    eventText(google.events).split("keeping the APIs of Google Cloud").length,
    2
  );
});

test("Google not answering is no missing account, and is asked again on the next tick", async () => {
  const google = world();
  google.its.down = true;
  await google.run(
    Effect.gen(function* down() {
      yield* settle;
      yield* pass(6);
      const { projects } = yield* status;
      assert.equal(projects[0]?.outcome, "unavailable");
      google.its.down = false;
      yield* fire(tick, new Date(300_000));
      yield* pass(6);
      const after = yield* status;
      assert.equal(after.projects[0]?.outcome, "all_on");
    }),
    true
  );
});

test("connect away is said once, kept typed for a caller, and looked at again on the next tick", async () => {
  const google = world();
  google.its.connectAnswers = false;
  await google.run(
    Effect.gen(function* away() {
      yield* settle;
      yield* pass(6);
      const failed = yield* Effect.flip(ensure);
      assert.equal(failed._tag, "ServiceUnavailable");
      yield* fire(tick, new Date(300_000));
      yield* pass(6);
      google.its.connectAnswers = true;
      yield* fire(tick, new Date(600_000));
      yield* pass(6);
      assert.equal(google.sent.length, 2);
    }),
    true
  );
  assert.equal(
    google.said.filter((line) =>
      line.startsWith("looking at the needed Google APIs failed")
    ).length,
    1
  );
});

test("no answer, log line or wide event holds the client ID or Google's words", async () => {
  const google = world();
  google.its.may = [];
  const report = await google.run(ensure);
  const everything = `${JSON.stringify(report)}${google.said.join("\n")}${eventText(google.events)}`;
  assert.ok(everything.includes(NUMBER));
  assert.equal(everything.includes("abc123"), false);
  assert.equal(everything.includes("private words"), false);
});
