// Google Health's own reads: what each asks connect to send, and what it makes of the answer.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { APPLE_HEALTH, sleep, steps, weight } from "../live/shapes.ts";
import {
  identity,
  listDevices,
  listOrigins,
  listPoints,
  reconcilePoints,
  rollUp,
} from "../src/contracts.ts";
import { asJson, bodyOf, objectAt } from "../src/points.ts";
import { ago, at, standIn } from "./harness.ts";

const data = {
  devices: [
    {
      batteryLevel: 80,
      batteryStatus: "HIGH",
      deviceType: "TRACKER",
      deviceVersion: "Fitbit Air",
      features: ["HEART_RATE", "SLEEP"],
      lastSyncTime: "2026-12-10T07:00:00Z",
      macAddress: "AA:BB:CC:DD:EE:FF",
      name: "users/me/pairedDevices/123",
    },
  ],
  identity: {
    healthUserId: "made-up-user-0001",
    legacyUserId: "ABC123",
    name: "users/me/identity",
  },
  points: {
    sleep: [sleep("made-up-night-0001", at(2, "20:57:30"))],
    steps: [
      steps(at(1, "07:05:00"), 40),
      steps(at(150, "12:00:00"), 5000, APPLE_HEALTH),
      steps(at(120, "12:00:00"), 4000, APPLE_HEALTH),
    ],
    weight: [weight(at(1, "06:30:00"), 72_500)],
  },
  totals: { [ago(1)]: 2310, [ago(2)]: 2250 },
};

test("identity names the Google Health and Fitbit user ids", async () => {
  const { run, sent } = standIn(data);
  const result = await run(call(identity, { account: "personal" }));
  assert.equal(sent[0]?.path, "/v4/users/me/identity");
  assert.deepEqual(result._tag === "Success" ? result.success : result, {
    fitbit_user_id: "ABC123",
    health_user_id: "made-up-user-0001",
  });
});

test("devices never carry the MAC address Google answers", async () => {
  const { run } = standIn(data);
  const result = await run(call(listDevices, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    devices: [
      {
        battery_level: 80,
        battery_status: "HIGH",
        features: ["HEART_RATE", "SLEEP"],
        id: "123",
        last_sync: "2026-12-10T07:00:00Z",
        type: "TRACKER",
        version: "Fitbit Air",
      },
    ],
    next_page_token: null,
  });
  assert.ok(!JSON.stringify(result.success).includes("AA:BB"));
});

test("listing points filters on the person's own days and keeps each point's origin and fields", async () => {
  const { run, sent } = standIn(data);
  const result = await run(
    call(listPoints, {
      data_type: "steps",
      from: ago(200),
      limit: 2,
      source_family: "all-sources",
      to: ago(100),
    })
  );
  assert.deepEqual(sent[0]?.query, {
    dataSourceFamily: "users/me/dataSourceFamilies/all-sources",
    filter: `steps.interval.civil_start_time >= "${ago(200)}" AND steps.interval.civil_start_time < "${ago(99)}"`,
    pageSize: "2",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_page_token, null);
  assert.deepEqual(result.success.points[0], {
    day: ago(120),
    id: null,
    origin: {
      app: "com.apple.Health",
      device: "iPhone",
      platform: "HEALTH_KIT",
      recording_method: "PASSIVELY_MEASURED",
    },
    values: {
      count: "4000",
      interval: {
        endTime: at(120, "12:01:00"),
        endUtcOffset: "0s",
        startTime: at(120, "12:00:00"),
        startUtcOffset: "0s",
      },
    },
  });
});

test("sleep is listed 25 at a time, and reconciled points name their point without a source", async () => {
  const { run, sent } = standIn(data);
  const listed = await run(
    call(listPoints, { data_type: "sleep", limit: 500 })
  );
  assert.equal(sent[0]?.query?.pageSize, "25");
  assert.ok(listed._tag === "Success");
  assert.equal(listed.success.points[0]?.id, "made-up-night-0001");
  assert.equal(listed.success.points[0]?.day, ago(1));

  const reconciled = await run(
    call(reconcilePoints, { data_type: "weight", from: ago(3) })
  );
  assert.equal(
    sent[1]?.path,
    "/v4/users/me/dataTypes/weight/dataPoints:reconcile"
  );
  assert.ok(reconciled._tag === "Success");
  assert.equal(reconciled.success.points[0]?.origin, null);
  assert.deepEqual(reconciled.success.points[0]?.values, {
    sampleTime: { physicalTime: at(1, "06:30:00"), utcOffset: "3600s" },
    weightGrams: 72_500,
  });
});

test("a daily roll-up sends Google's civil range and answers each day's sums", async () => {
  const { readingPosts, run, sent } = standIn(data);
  const result = await run(
    call(rollUp, { data_type: "total-calories", from: ago(2), to: ago(1) })
  );
  const [year, month, day] = ago(2).split("-").map(Number);
  assert.equal(sent[0]?.method, "POST");
  assert.equal(
    sent[0]?.path,
    "/v4/users/me/dataTypes/total-calories/dataPoints:dailyRollUp"
  );
  // Connect cannot see that this POST changes nothing.
  assert.deepEqual(readingPosts, [sent[0]?.path]);
  assert.deepEqual(objectAt(asJson(bodyOf(sent[0]?.body)), "range", "start"), {
    date: { day, month, year },
    time: {},
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.days.toSorted((a, b) => a.date.localeCompare(b.date)),
    [
      { date: ago(2), values: { kcalSum: 2250 } },
      { date: ago(1), values: { kcalSum: 2310 } },
    ]
  );
});

test("origins say which platform wrote points and from when to when: the Apple Health question", async () => {
  const { run } = standIn(data);
  const result = await run(
    call(listOrigins, { data_types: ["steps", "weight"], from: ago(365) })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.complete, true);
  assert.equal(result.success.stopped, null);
  const apple = result.success.origins.find(
    (each) => each.platform === "HEALTH_KIT"
  );
  assert.deepEqual(apple, {
    app: "com.apple.Health",
    data_type: "steps",
    device: "iPhone",
    first: at(150, "12:00:00"),
    last: at(120, "12:00:00"),
    platform: "HEALTH_KIT",
    points: 2,
    recording_method: "PASSIVELY_MEASURED",
  });
  assert.deepEqual(
    result.success.origins
      .map((each) => `${each.data_type}:${each.platform}`)
      .toSorted(),
    ["steps:FITBIT", "steps:HEALTH_KIT", "weight:FITBIT"]
  );
});

test("origins stop at the request limit and say where", async () => {
  const { run, sent } = standIn(data, { requestsPerPull: 1 });
  const result = await run(
    call(listOrigins, { data_types: ["steps", "weight"] })
  );
  assert.equal(sent.length, 1);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.complete, false);
  assert.deepEqual(result.success.stopped, {
    data_type: "weight",
    read_back_to: null,
  });
});
