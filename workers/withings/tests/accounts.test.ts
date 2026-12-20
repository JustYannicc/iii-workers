// The pull as the health layer drives it: to the end with health's own drainPull, one account at
// a time in turns, and refused, saying why, while no Withings sign-in is offered.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { PullRefused } from "health/backend";
import { drainPull } from "health/testing";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  confirmMeasures,
  getGoals,
  getHeart,
  intraday,
  listActivity,
  listDevices,
  listHeart,
  listMeasures,
  listSleep,
  listWorkouts,
  pull,
  SignInNotOffered,
  sleepSeries,
} from "../src/contracts.ts";
import { readCursor } from "../src/cursor.ts";
import { service, SignIn } from "../src/service.ts";
import { accountNamed, fake, measures, ok, withings } from "./fixtures.ts";

test("drained the way the layer drains it, every record is one the layer keeps, and no answer is over its limit", async () => {
  const stand = withings(fake());
  const result = await stand.run(drainPull("withings"));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const drained = result.success;
  assert.deepEqual(drained.refused, []);
  assert.ok(drained.answers.every((answer) => answer.account === "work"));
  assert.ok(drained.answers.every((answer) => answer.records.length <= 5000));
  const types = new Set(drained.records.map((record) => record.type));
  assert.deepEqual([...types].toSorted(), [
    "daily",
    "sample",
    "sleep",
    "workout",
  ]);
  // Both nights, with their stages.
  const nights = drained.records.filter((record) => record.type === "sleep");
  assert.equal(nights.length, 2);
  assert.ok(nights.every((sleep) => sleep.stages.length === 5));
  // Caught up, recent days were read again and declared whole for every type.
  assert.deepEqual(drained.complete.map((window) => window.of).toSorted(), [
    "daily",
    "sample",
    "sleep",
    "workout",
  ]);
});

test("with several accounts, each answer is for one, they take turns, and more holds until each has answered", async () => {
  const accounts = [accountNamed("work"), accountNamed("home")];
  const stand = withings(fake(), { accounts, settings: { recentDays: 0 } });
  const result = await stand.run(drainPull("withings"));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { answers } = result.success;
  assert.deepEqual(
    answers.map((answer) => [answer.account, answer.more]),
    [
      ["home", true],
      ["work", false],
    ]
  );
  // Each account's requests were sent as that account.
  assert.deepEqual(
    [...new Set(stand.sent.map((sent) => sent.account ?? ""))].toSorted(
      (a, b) => a.localeCompare(b)
    ),
    ["home", "work"]
  );
  // Every account keeps its own place.
  const { cursor } = readCursor(answers.at(-1)?.cursor);
  assert.deepEqual(Object.keys(cursor.accounts).toSorted(), ["home", "work"]);
  assert.deepEqual(cursor.round, []);

  // The next sync starts a new round with the first account again.
  const again = await stand.run(
    call(pull, { cursor: answers.at(-1)?.cursor ?? "" })
  );
  assert.ok(again._tag === "Success");
  assert.deepEqual([again.success.account, again.success.more], ["home", true]);
});

test("an account with history left goes to the back of the round, so it never holds another back", async () => {
  const accounts = [accountNamed("work"), accountNamed("home")];
  const small = { accounts, settings: { recentDays: 0, requestsPerPull: 4 } };
  // Measures always have another page: an account with years of weigh-ins.
  const long = fake({
    "/measure getmeas": () => ok(measures(1, 7)),
  });
  const first = await withings(long, small).run(call(pull, {}));
  assert.ok(first._tag === "Success");
  assert.deepEqual([first.success.account, first.success.more], ["home", true]);
  assert.deepEqual(readCursor(first.success.cursor).cursor.round, [
    "work",
    "home",
  ]);
  const second = await withings(long, small).run(
    call(pull, { cursor: first.success.cursor })
  );
  assert.ok(second._tag === "Success");
  assert.equal(second.success.account, "work");
});

test("an account waiting for a person is passed over; when every one waits, the pull says so with its link", async () => {
  const mixed = withings(fake(), {
    accounts: [accountNamed("home", "needs_sign_in"), accountNamed("work")],
    settings: { recentDays: 0 },
  });
  const passed = await mixed.run(drainPull("withings"));
  assert.ok(passed._tag === "Success");
  assert.ok(
    passed.success.answers.every((answer) => answer.account === "work")
  );

  const waiting = await withings(fake(), {
    accounts: [accountNamed("home", "needs_sign_in")],
  }).run(call(pull, {}));
  assert.ok(
    waiting._tag === "Failure" && waiting.failure instanceof PullRefused
  );
  assert.equal(
    waiting.failure.sign_in_url,
    "http://127.0.0.1:3111/connect/start?service=withings&account=home"
  );

  const none = withings(fake(), { accounts: [] });
  const empty = await none.run(call(pull, {}));
  assert.ok(empty._tag === "Failure" && empty.failure instanceof PullRefused);
  assert.match(empty.failure.reason, /No Withings account is connected/u);
  assert.equal(none.sent.length, 0);
});

const DAYS = { from: "2026-12-01", to: "2026-12-10" };
const HOURS = { end: "2026-12-10T08:00:00Z", start: "2026-12-09T22:00:00Z" };

// Every function that asks Withings, the one write among them.
const asking = {
  "withings::activity::list": call(listActivity, DAYS),
  "withings::devices::list": call(listDevices, {}),
  "withings::goals::get": call(getGoals, {}),
  "withings::heart::get": call(getHeart, { signal: 4001 }),
  "withings::heart::list": call(listHeart, { start: "2026-12-01T00:00:00Z" }),
  "withings::intraday::get": call(intraday, HOURS),
  "withings::measures::confirm": call(confirmMeasures, {
    group: 102,
    theirs: true,
  }),
  "withings::measures::list": call(listMeasures, {}),
  "withings::sleep::list": call(listSleep, DAYS),
  "withings::sleep::series": call(sleepSeries, HOURS),
  "withings::workouts::list": call(listWorkouts, DAYS),
} as const;

// Each call's answer is set aside: only whether it refused matters.
const refusals = Object.entries(asking).map(
  ([id, asked]) =>
    [id, Effect.asVoid<unknown, unknown, IIIWorker>(asked)] as const
);

test("while connect cannot sign anyone in to Withings, the pull and every function that asks Withings refuse saying why, and nothing is sent", async () => {
  const stand = withings(fake(), { signIn: "refused" });
  const pulled = await stand.run(call(pull, {}));
  assert.ok(pulled._tag === "Failure" && pulled.failure instanceof PullRefused);
  assert.match(pulled.failure.reason, /connect offers no Withings sign-in/u);
  assert.match(pulled.failure.reason, /action=requesttoken/u);
  assert.match(pulled.failure.reason, /userid/u);
  assert.equal(pulled.failure.sign_in_url, undefined);

  assert.equal(refusals.length, 11);
  const results = await Promise.all(
    refusals.map(async ([id, asked]) => [id, await stand.run(asked)] as const)
  );
  for (const [id, result] of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof SignInNotOffered,
      `${id}: ${JSON.stringify(result)}`
    );
  }
  assert.equal(stand.sent.length, 0);
});

test("left to its default, the worker offers no Withings sign-in", async () => {
  const signIn = await Effect.runPromise(
    Effect.gen(function* reading() {
      return yield* SignIn;
    })
  );
  assert.equal(signIn, "refused");
  assert.match(service.service.connecting?.not_yet ?? "", /token request/u);
  assert.equal(service.service.connecting?.app_from, undefined);
});
