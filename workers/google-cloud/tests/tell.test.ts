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
  assert.deepEqual(google.told, [
    {
      body: `Our Google services need APIs switched on in Google Cloud project ${NUMBER}, and no connected account may do that. Connect the Google account that owns the project on Connections. The link shows who that is. If that account is connected already, switch on the Service Usage API in the project once: https://console.cloud.google.com/apis/library/serviceusage.googleapis.com?project=${NUMBER}`,
      link: `https://console.cloud.google.com/iam-admin/iam?project=${NUMBER}`,
      title: "Connect the owner of your Google Cloud project",
    },
  ]);
  await google.run(
    Effect.gen(function* rightThenWrong() {
      google.its.may = ["work"];
      yield* start;
      assert.equal(google.told.length, 1);
      google.its.may = [];
      google.its.services.push("google-meet");
      yield* look;
    }),
    true
  );
  assert.equal(google.told.length, 2);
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
          body: `Google would not switch on Google Calendar API in Google Cloud project ${NUMBER}. Open the link to switch on what is missing.`,
          link: `https://console.cloud.google.com/apis/enableflow?apiid=${CALENDAR}&project=${NUMBER}`,
          title: "Switch on Google APIs by hand",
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
  assert.ok(
    google.told[1]?.link?.includes(`apiid=${CALENDAR},${GMAIL}&`) === true
  );
  assert.ok(google.told[1]?.body.includes("Google Calendar API and Gmail API"));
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
