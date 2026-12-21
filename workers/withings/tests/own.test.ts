// Withings' own reads on a stand-in for connect: what each asks, and what it makes of the answer.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  intraday,
  listActivity,
  listDevices,
  listMeasures,
  listSleep,
  listWorkouts,
  RangeRefused,
  sleepSeries,
  WithingsRefused,
} from "../src/contracts.ts";
import {
  activity,
  freeNight,
  measures,
  night,
  NIGHT_START,
  ok,
  refusal,
  segmentsFor,
  summaries,
  withings,
  workouts,
} from "./fixtures.ts";

test("measures come back as groups with every type decoded, the layer's or not", async () => {
  const stand = withings(ok(measures()));
  const result = await stand.run(
    call(listMeasures, {
      end: "2025-12-11T00:00:00Z",
      start: "2025-12-01T00:00:00Z",
      types: [1, 155],
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(stand.sent[0]?.query, {
    action: "getmeas",
    category: "1",
    enddate: "1765411200",
    meastypes: "1,155",
    startdate: "1764547200",
  });
  const [group] = result.success.groups;
  assert.deepEqual(group?.measures, [
    { name: "weight_kg", type: 1, value: 65.75 },
    { name: "fat_ratio_percent", type: 6, value: 22.15 },
    { name: "body_temperature_c", type: 71, value: 37 },
    { name: "vascular_age", type: 155, value: 41 },
  ]);
  assert.equal(group?.device, "Body+");
  assert.equal(result.success.time_zone, "Europe/Berlin");
  assert.equal(result.success.more, false);
});

test("activity days keep Withings' own numbers and where each came from", async () => {
  const stand = withings(ok(activity(true, 300)));
  const result = await stand.run(
    call(listActivity, { from: "2025-12-01", to: "2025-12-10" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(stand.sent[0]?.query?.startdateymd, "2025-12-01");
  assert.deepEqual(
    result.success.days.map((day) => [day.device, day.brand, day.values.steps]),
    [
      ["ScanWatch 2", 1, 8000],
      ["GoogleFit tracker", 18, 1209],
    ]
  );
  assert.equal(result.success.days[1]?.values.hr_average, 80);
  assert.deepEqual([result.success.more, result.success.offset], [true, 300]);
});

test("nights come with every number Withings gave, and none it did not", async () => {
  const stand = withings(ok(summaries([night, freeNight])));
  const result = await stand.run(
    call(listSleep, { from: "2021-04-18", to: "2021-04-19" })
  );
  assert.ok(result._tag === "Success");
  const [paid, free] = result.success.nights;
  assert.equal(paid?.data.sleep_score, 37);
  assert.equal(paid?.device, "Sleep Analyzer");
  assert.equal(free?.data.sleep_score, undefined);
  assert.equal(free?.data.total_sleep_time, 21_000);
});

test("a night's series: states in order and minute-by-minute numbers", async () => {
  const stand = withings(ok(segmentsFor(NIGHT_START, NIGHT_START + 5000)));
  const result = await stand.run(
    call(sleepSeries, {
      end: "2021-04-17T21:54:13Z",
      start: "2021-04-17T20:30:53Z",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(
    stand.sent[0]?.query?.data_fields,
    "hr,rr,snoring,rmssd,sdnn_1,mvt_score"
  );
  assert.deepEqual(
    result.success.segments.map((segment) => [segment.state, segment.stage]),
    [
      [0, "awake"],
      [1, "light"],
      [2, "deep"],
      [3, "rem"],
      [15, "out_of_bed"],
    ]
  );
  assert.deepEqual(result.success.series.hr, [
    { at: "2021-04-17T20:30:53Z", value: 70 },
  ]);
  assert.deepEqual(result.success.series.rr, []);
});

test("a span over 24 hours is refused before Withings is asked", async () => {
  const stand = withings(ok({}));
  const span = { end: "2026-01-02T01:00:00Z", start: "2026-01-01T00:00:00Z" };
  const series = await stand.run(call(sleepSeries, span));
  assert.ok(
    series._tag === "Failure" && series.failure instanceof RangeRefused
  );
  const backwards = await stand.run(
    call(intraday, { end: span.start, start: span.end })
  );
  assert.ok(
    backwards._tag === "Failure" && backwards.failure instanceof RangeRefused
  );
  assert.equal(stand.sent.length, 0);
});

test("intraday points are in time order, without the device's ids", async () => {
  const stand = withings(
    ok({
      series: {
        "1765400060": {
          calories: 1.5,
          deviceid: "dev-secret-2",
          model: "ScanWatch 2",
          model_id: 93,
          steps: 30,
        },
        "1765400000": { heart_rate: 61, model: "ScanWatch 2" },
      },
    })
  );
  const result = await stand.run(
    call(intraday, {
      end: "2025-12-11T00:00:00Z",
      start: "2025-12-10T00:00:00Z",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.points, [
    {
      at: "2025-12-10T20:53:20Z",
      device: "ScanWatch 2",
      values: { heart_rate: 61 },
    },
    {
      at: "2025-12-10T20:54:20Z",
      device: "ScanWatch 2",
      values: { calories: 1.5, steps: 30 },
    },
  ]);
});

test("workouts and devices read as Withings has them", async () => {
  const stand = withings((sent) =>
    sent.path === "/v2/user"
      ? ok({
          devices: [
            {
              battery: "high",
              deviceid: "made-up-device-3",
              first_session_date: 1_700_000_000,
              hash_deviceid: "made-up-hash-3",
              last_session_date: null,
              model: "Sleep Analyzer",
              model_id: 63,
              timezone: "Europe/Berlin",
              type: "Sleep Monitor",
            },
          ],
        })
      : ok(workouts())
  );
  const devices = await stand.run(call(listDevices, {}));
  assert.ok(devices._tag === "Success");
  assert.deepEqual(devices.success.devices[0], {
    battery: "high",
    deviceid: "made-up-device-3",
    first_session: "2023-11-14T22:13:20Z",
    hash_deviceid: "made-up-hash-3",
    model: "Sleep Analyzer",
    model_id: 63,
    time_zone: "Europe/Berlin",
    type: "Sleep Monitor",
  });
  const list = await stand.run(
    call(listWorkouts, { from: "2025-12-01", to: "2025-12-10" })
  );
  assert.ok(list._tag === "Success");
  assert.deepEqual(
    list.success.workouts.map((workout) => [
      workout.activity,
      workout.category,
    ]),
    [
      ["running", 2],
      ["other", 999],
    ]
  );
});

test("a refusal in Withings' body reaches the caller with only its status", async () => {
  const stand = withings(refusal(503, "Invalid params"));
  const result = await stand.run(call(listDevices, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof WithingsRefused
  );
  assert.equal(result.failure.status, 503);
  assert.equal(
    result.failure.message,
    "Withings refused the request (status 503): Check the Withings response status."
  );
});

test("a numeric token refusal in a JSON answer reaches the worker as a 401", async () => {
  const answer = refusal(100, "invalid_token");
  assert.equal(answer.content_type, "application/json");
  const result = await withings(answer).run(call(listDevices, {}));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceRefused"
  );
  assert.equal(result.failure.status, 401);
});
