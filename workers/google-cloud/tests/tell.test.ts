// The person hears what only they can put right: once per change of a project, over restarts too.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, eventText } from "iii-effect";
import { test } from "vitest";

import { ensureApis, lookAgain, statusApis } from "../src/contracts.ts";
import { account, CLIENT_ID, NUMBER, pass, settle, world } from "./google.ts";

const CALENDAR = "calendar-json.googleapis.com";
const GMAIL = "gmail.googleapis.com";
const REFUSED = { code: "NOT_FOUND", status: 404 };

/** The look a start or an event asks for. */
const look = call(lookAgain, {}).pipe(Effect.andThen(pass(6)));
const start = settle.pipe(Effect.andThen(pass(6)));

test("the owner is asked for once, not again after a restart, and again after it was put right", async () => {
  const google = world();
  google.its.may = [];
  await google.run(start.pipe(Effect.andThen(look)), true);
  await google.run(start, true);
  const [first] = google.told;
  assert.deepEqual(google.told, [
    {
      actions: [
        {
          label: "Switch on the Service Usage API",
          link: `https://console.cloud.google.com/apis/library/serviceusage.googleapis.com?project=${NUMBER}`,
        },
      ],
      body: "Our Google services need the Google account that owns your Google Cloud project. Open Inbox in iii to see what to do.",
      deliveryId: first?.deliveryId,
      details: `Our Google services need APIs switched on in Google Cloud project ${NUMBER}, and no connected account may do that. Connect the Google account that owns the project on Connections. The link shows who that is. If that account is connected already, switch on the Service Usage API in the project once.`,
      link: `https://console.cloud.google.com/iam-admin/iam?project=${NUMBER}`,
      title: "Google Cloud needs you",
    },
  ]);
  assert.deepEqual(google.takenBack, []);
  await google.run(
    Effect.gen(function* rightThenWrong() {
      google.its.may = ["work"];
      yield* start;
      assert.equal(google.told.length, 1);
      assert.deepEqual(google.takenBack, [first?.deliveryId]);
      google.its.may = [];
      google.its.services.push("google-meet");
      yield* look;
    }),
    true
  );
  assert.equal(google.told.length, 2);
  assert.notEqual(google.told[1]?.deliveryId, first?.deliveryId);
});

test("trouble that comes back after another is told again", async () => {
  const google = world();
  google.its.refuses.set(CALENDAR, REFUSED);
  await google.run(
    Effect.gen(function* backAndForth() {
      yield* start;
      google.its.on.delete(GMAIL);
      google.its.refuses.set(GMAIL, REFUSED);
      google.its.waits = false;
      google.its.notifies = false;
      yield* look;
      google.its.notifies = true;
      yield* look;
      google.its.refuses.delete(GMAIL);
      yield* look;
    }),
    true
  );
  const ids = google.told.map((each) => each.deliveryId);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(google.takenBack, ids.slice(0, 2));
});

test("a notice notify still tries to deliver is not sent a second time", async () => {
  const google = world();
  google.its.may = [];
  google.its.waits = true;
  await google.run(start.pipe(Effect.andThen(look)), true);
  await google.run(start, true);
  assert.equal(google.told.length, 1);
});

test("refused APIs are named with a link for exactly those, and told again only when they change", async () => {
  const google = world();
  google.its.refuses.set(CALENDAR, REFUSED);
  await google.run(
    Effect.gen(function* refusals() {
      yield* start;
      yield* look;
      assert.deepEqual(google.told, [
        {
          body: "Google did not switch on something our Google services need. Open Inbox in iii to switch it on.",
          deliveryId: google.told[0]?.deliveryId,
          details: `Google would not switch on Google Calendar API in Google Cloud project ${NUMBER}. Open the link to switch on what is missing.`,
          link: `https://console.cloud.google.com/apis/enableflow?apiid=${CALENDAR}&project=${NUMBER}`,
          title: "Google Cloud needs you",
        },
      ]);
      google.its.on.delete(GMAIL);
      google.its.refuses.set(GMAIL, REFUSED);
      yield* look;
      yield* look;
    }),
    true
  );
  assert.equal(google.told.length, 2);
  assert.deepEqual(google.takenBack, [google.told[0]?.deliveryId]);
  assert.ok(
    google.told[1]?.link?.includes(`apiid=${CALENDAR},${GMAIL}&`) === true
  );
  assert.ok(
    (google.told[1]?.details ?? "").includes(
      "Google Calendar API and Gmail API"
    )
  );
});

test("nothing is told while no account has Google Cloud on, or while one that may be the owner has to sign in again", async () => {
  const google = world();
  google.its.accounts = [account("mail", { services: ["gmail"] })];
  await google.run(
    Effect.gen(function* notBegun() {
      yield* start;
      const { projects } = yield* call(statusApis, {});
      assert.equal(projects[0]?.outcome, "no_account");
      assert.deepEqual(google.told, []);
      google.its.accounts = [account("work", { status: "needs_sign_in" })];
      yield* look;
      const lapsed = yield* call(statusApis, {});
      assert.equal(lapsed.projects[0]?.accounts[0]?.result, "sign_in_needed");
      assert.deepEqual(google.told, []);
      assert.deepEqual(google.sent, []);
      // Signed in again, and Google refuses it: now the owner is missing.
      google.its.may = [];
      google.its.accounts = [account("work")];
      yield* look;
    }),
    true
  );
  assert.equal(google.told.length, 1);
});

test("what passes by itself is not told: no answer, an operation still going, a spent quota", async () => {
  const google = world();
  google.its.down = true;
  await google.run(
    Effect.gen(function* passing() {
      yield* start;
      google.its.down = false;
      google.its.refuses.set(GMAIL, {
        code: "RESOURCE_EXHAUSTED",
        status: 429,
      });
      yield* look;
      google.its.refuses.clear();
      google.its.reads = 1000;
      yield* call(lookAgain, {});
      yield* pass(30);
      const { projects } = yield* call(statusApis, {});
      assert.equal(projects[0]?.outcome, "switching_on");
    }),
    true
  );
  assert.deepEqual(google.told, []);
});

test("a call of apis::ensure tells nobody; the next look by itself does", async () => {
  const google = world();
  google.its.may = [];
  await google.run(call(ensureApis, {}));
  assert.deepEqual(google.told, []);
  await google.run(start, true);
  assert.equal(google.told.length, 1);
});

test("without notify the look stands, it is said once, and the next look tells", async () => {
  const google = world();
  google.its.may = [];
  google.its.notifies = false;
  await google.run(
    Effect.gen(function* missing() {
      yield* start;
      yield* look;
      const { projects } = yield* call(statusApis, {});
      assert.equal(projects[0]?.outcome, "no_account");
      const failed = `telling the person about Google Cloud project ${NUMBER} failed`;
      assert.equal(eventText(google.events).split(failed).length, 2);
      google.its.notifies = true;
      yield* look;
      yield* look;
    }),
    true
  );
  assert.equal(google.told.length, 1);
  const words = JSON.stringify(google.told);
  assert.equal(words.includes(CLIENT_ID), false);
  assert.equal(words.includes("@"), false);
});
