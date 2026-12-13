// The opt-in services' reads: data points of an opt-in type, ECG and rhythm notifications, a
// workout's route, settings and profile, each through the service whose scopes reach it; a service
// not turned on reaches the caller as connect's SignInRequired with its link; and what the API does
// not offer refuses with the app as the route.
import assert from "node:assert/strict";
import { test } from "node:test";

import { SignInRequired } from "connect/contracts";
import { Effect } from "effect";
import { call, eventText, waitFor } from "iii-effect";

import type { HealthData } from "../live/fake-api.ts";
import {
  ecg,
  IRN_PROFILE,
  mindfulness,
  mood,
  period,
  PROFILE,
  rhythmNotification,
  SETTINGS,
  tcx,
} from "../live/opt-in-shapes.ts";
import { steps } from "../live/shapes.ts";
import {
  exerciseRoute,
  getProfile,
  getSettings,
  listEcg,
  listFood,
  listPoints,
  listRhythmNotifications,
  rhythmStatus,
  setTimeZone,
} from "../src/contracts.ts";
import { ago, at, standIn, stored, watched } from "./harness.ts";

const DATA: HealthData = {
  irnProfile: IRN_PROFILE,
  points: {
    electrocardiogram: [ecg("ecg-1", at(4, "09:00:00"))],
    "irregular-rhythm-notification": [
      rhythmNotification("irn-1", at(12, "03:00:00")),
    ],
    "menstrual-period": [period("period-1", at(14, "07:00:00"), 5)],
    "mindfulness-session": [mindfulness("calm-1", at(1, "20:00:00"), 600)],
    moods: [mood("mood-1", at(1, "21:00:00"), ["CALM"])],
    steps: [steps(at(1, "08:00:00"), 420)],
  },
  profile: PROFILE,
  routes: {
    "ex-1": tcx(at(3, "17:00:00"), [
      [51.5007, -0.1246],
      [51.501, -0.1232],
      [51.5014, -0.1219],
    ]),
  },
  settings: SETTINGS,
};

await test("data points of an opt-in type are read through its service", async () => {
  const cases = [
    { service: "google-health-mind", type: "moods", version: "v4" },
    { service: "google-health-cycle", type: "menstrual-period", version: "v4" },
    {
      service: "google-health-mind",
      type: "mindfulness-session",
      version: "v4beta",
    },
    { service: "google-health", type: "steps", version: "v4" },
  ] as const;
  await Promise.all(
    cases.map(async (each) => {
      const { run, sent } = standIn(DATA);
      const result = await run(
        call(listPoints, { data_type: each.type, from: ago(20) })
      );
      assert.ok(result._tag === "Success", JSON.stringify(result));
      assert.equal(result.success.points.length, 1, each.type);
      assert.equal(sent[0]?.service, each.service);
      assert.equal(
        sent[0]?.path,
        `/${each.version}/users/me/dataTypes/${each.type}/dataPoints`
      );
    })
  );
});

await test("ECG readings and rhythm notifications come through the heart-rhythm service", async () => {
  const readings = standIn(DATA);
  const listed = await readings.run(
    call(listEcg, { since: "2026-12-01T00:00:00+01:00" })
  );
  assert.ok(listed._tag === "Success", JSON.stringify(listed));
  assert.deepEqual(
    listed.success.readings.map((each) => each.id),
    ["ecg-1"]
  );
  assert.equal(
    listed.success.readings[0]?.values.resultClassification,
    "NORMAL_SINUS_RHYTHM"
  );
  assert.equal(readings.sent[0]?.service, "google-health-heart-rhythm");
  assert.equal(
    readings.sent[0]?.query?.filter,
    'electrocardiogram.interval.start_time >= "2026-11-30T23:00:00.000Z"'
  );

  const alerts = standIn(DATA);
  const notified = await alerts.run(call(listRhythmNotifications, {}));
  assert.ok(notified._tag === "Success", JSON.stringify(notified));
  assert.deepEqual(
    notified.success.notifications.map((each) => each.id),
    ["irn-1"]
  );
  assert.equal(alerts.sent[0]?.query?.filter, undefined);

  const status = standIn(DATA);
  const enrolled = await status.run(call(rhythmStatus, {}));
  assert.ok(enrolled._tag === "Success", JSON.stringify(enrolled));
  assert.deepEqual(enrolled.success, {
    enrolled: true,
    last_update: "2026-12-09T06:00:00Z",
    onboarded: true,
  });
  assert.equal(status.sent[0]?.path, "/v4/users/me/irnProfile");
  assert.equal(status.sent[0]?.service, "google-health-heart-rhythm");
});

await test("a workout's route is its TCX export through the location service, kept in storage", async () => {
  const { run, sent } = standIn(DATA);
  const result = await run(call(exerciseRoute, { id: "ex-1", partial: true }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.bucket, "google-health");
  assert.equal(result.success.trackpoints, 3);
  // Kept at a random key, naming neither the account nor the workout.
  assert.match(
    result.success.key,
    /^routes\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tcx$/u
  );
  // The answer holds no position; storage holds the document.
  assert.ok(!JSON.stringify(result.success).includes("51.50"));
  const kept = stored.get(`google-health/${result.success.key}`);
  assert.match(kept?.toString("utf-8") ?? "", /<TrainingCenterDatabase/u);
  assert.equal(sent[0]?.service, "google-health-location");
  assert.equal(
    sent[0]?.path,
    "/v4/users/me/dataTypes/exercise/dataPoints/ex-1:exportExerciseTcx"
  );
  assert.equal(sent[0]?.query?.partialData, "true");

  const missing = standIn(DATA);
  const none = await missing.run(call(exerciseRoute, { id: "ex-9" }));
  assert.ok(none._tag === "Failure");
  assert.equal(none.failure._tag, "ServiceRefused");

  // A storage worker without the bucket the environment names fails as ServiceUnavailable.
  process.env.GOOGLE_HEALTH_ROUTE_BUCKET = "missing";
  try {
    const nowhere = standIn(DATA);
    const refused = await nowhere.run(call(exerciseRoute, { id: "ex-1" }));
    assert.ok(refused._tag === "Failure", JSON.stringify(refused));
    assert.ok(
      refused.failure._tag === "ServiceUnavailable" &&
        refused.failure.service === "storage"
    );
  } finally {
    delete process.env.GOOGLE_HEALTH_ROUTE_BUCKET;
  }
});

await test("a route over 10 MiB fails with RouteTooLarge, and nothing is kept", async () => {
  const before = stored.size;
  const big = `<TrainingCenterDatabase>${"<Trackpoint></Trackpoint>".repeat(420_000)}</TrainingCenterDatabase>`;
  const { run } = standIn({ ...DATA, routes: { "ex-big": big } });
  const result = await run(call(exerciseRoute, { id: "ex-big" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "RouteTooLarge",
    JSON.stringify(result).slice(0, 300)
  );
  assert.equal(result.failure.bytes, Buffer.byteLength(big));
  assert.equal(result.failure.limit_bytes, 10 * 1024 * 1024);
  assert.match(result.failure.reason, /10 MiB/u);
  assert.equal(stored.size, before);
});

await test("the route's wide event has its count, never a position", async () => {
  const { events, run } = watched(DATA);
  await run(call(exerciseRoute, { id: "ex-1" }));
  await Effect.runPromise(
    waitFor("the route's wide event", () =>
      events.some((each) =>
        JSON.stringify(each).includes("google-health::exercises::route")
      )
    )
  );
  const text = eventText(events);
  assert.ok(text.includes('"trackpoints":3'), text);
  for (const secret of ["51.50", "-0.12"]) {
    assert.ok(!text.includes(secret), `${secret} reached a wide event`);
  }
});

await test("settings and profile are read, the profile through its own service", async () => {
  const settings = standIn(DATA);
  const read = await settings.run(call(getSettings, {}));
  assert.ok(read._tag === "Success", JSON.stringify(read));
  assert.equal(read.success.weight_unit, "WEIGHT_UNIT_KILOGRAMS");
  assert.equal(read.success.time_zone, "Europe/London");
  assert.equal(settings.sent[0]?.service, "google-health");

  const profile = standIn(DATA);
  const found = await profile.run(call(getProfile, {}));
  assert.ok(found._tag === "Success", JSON.stringify(found));
  assert.deepEqual(found.success, {
    age: 34,
    member_since: "2019-05-03",
    running_stride_auto_mm: 1120,
    running_stride_mm: null,
    walking_stride_auto_mm: 740,
    walking_stride_mm: 760,
  });
  assert.equal(profile.sent[0]?.service, "google-health-profile");
});

await test("a service not turned on reaches the caller as SignInRequired with its link", async () => {
  const link = "https://engine.example.com/connect/start?account=personal";
  const { run } = standIn(DATA, {}, (sent) =>
    sent.service === "google-health-heart-rhythm"
      ? new SignInRequired({
          account: "personal",
          reason: "Google Health (ECG and irregular rhythm) is not turned on.",
          service: "google-health-heart-rhythm",
          sign_in_url: link,
        })
      : undefined
  );
  const result = await run(call(listEcg, {}));
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof SignInRequired);
  assert.equal(result.failure.sign_in_url, link);
});

await test("reading food and changing the time zone refuse with the app as the route", async () => {
  const { run, sent } = standIn(DATA);
  const food = await run(call(listFood, {}));
  assert.ok(food._tag === "Failure" && food.failure._tag === "NotOffered");
  assert.match(food.failure.reason, /no scope that reads nutrition/u);
  const zone = await run(call(setTimeZone, {}));
  assert.ok(zone._tag === "Failure" && zone.failure._tag === "NotOffered");
  assert.match(zone.failure.route, /Google Health app/u);
  assert.equal(sent.length, 0);
});
