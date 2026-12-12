// google-health::health::pull against a fake Google Health: what each point becomes in the health
// layer's shapes, and how the backfill walks back through history. tests/pass.test.ts has the
// recent days read again and declared whole.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { HealthRecord } from "health/contracts";

import {
  activeZoneMinutes,
  APPLE_HEALTH,
  distance,
  FITBIT_AIR,
  heartRate,
  height,
  hrv,
  restingHeartRate,
  sleep,
  sleepTemperature,
  steps,
  walk,
  weight,
} from "../live/shapes.ts";
import { readCursor } from "../src/cursor.ts";
import type { Json } from "../src/points.ts";
import { PULLED } from "../src/records.ts";
import { backfillLeft } from "../src/steps.ts";
import { ago, at, drain, ofKind, pulled } from "./harness.ts";

const recent = {
  "active-zone-minutes": [activeZoneMinutes(at(1, "07:10:00"), 2)],
  "daily-resting-heart-rate": [restingHeartRate(ago(1), 58)],
  "daily-sleep-temperature-derivations": [sleepTemperature(ago(1), 34.1, 33.6)],
  distance: [distance(at(1, "07:05:00"), 31_250)],
  exercise: [walk("made-up-workout-0001", at(1, "11:00:00"))],
  "heart-rate": [heartRate(at(1, "08:00:00"), 72, FITBIT_AIR, "-14400s")],
  "heart-rate-variability": [hrv(at(1, "03:00:00"), 41.5, 52.25)],
  height: [height(at(2, "09:00:00"), 1820)],
  sleep: [sleep("made-up-night-0001", at(2, "20:57:30"))],
  steps: [
    steps(at(1, "07:05:00"), 40),
    // A worn minute without a step: no count at all.
    steps(at(1, "07:06:00")),
    // The same minute, copied in from Apple Health: another source, another key.
    steps(at(1, "07:05:00"), 38, APPLE_HEALTH),
  ],
  weight: [weight(at(1, "06:30:00"), 72_500)],
};

const sampleOf = (records: readonly HealthRecord[], kind: string) => {
  const [one] = ofKind(records, kind);
  assert.ok(one?.type === "sample", `a ${kind} sample`);
  return one;
};

const valuesOf = (records: readonly HealthRecord[], kind: string) =>
  ofKind(records, kind).map((each) =>
    "value" in each ? each.value : Number.NaN
  );

const everything = async () => {
  const { output } = await pulled(
    { points: recent, totals: { [ago(1)]: 2310 } },
    undefined,
    { requestsPerPull: 100 }
  );
  return output.records;
};

await test("steps keep their origin, Apple Health's apart from the Fitbit's, and a minute without a count is 0", async () => {
  const records = await everything();
  assert.deepEqual(
    valuesOf(records, "steps").toSorted((a, b) => a - b),
    [0, 38, 40]
  );
  const stepped = ofKind(records, "steps");
  const fitbit = stepped.find((each) => "value" in each && each.value === 40);
  const apple = stepped.find((each) => "value" in each && each.value === 38);
  assert.ok(fitbit?.type === "sample" && apple?.type === "sample");
  assert.deepEqual(fitbit.origin, { app: "fitbit", device: "Fitbit Air" });
  assert.deepEqual(apple.origin, {
    app: "health_kit/com.apple.Health",
    device: "iPhone",
  });
  assert.notEqual(fitbit.key, apple.key);
});

await test("a day read whole gets the wear time of each wearable: its minutes of steps, with or without a count", async () => {
  const { output } = await pulled(
    {
      points: {
        steps: [
          ...recent.steps,
          // Hand-entered steps and a phone's say nothing about the wrist.
          steps(at(1, "09:00:00"), 500, {
            platform: "FITBIT",
            recordingMethod: "MANUAL",
          }),
          steps(at(3, "12:00:00"), 70, APPLE_HEALTH),
        ],
      },
    },
    undefined,
    { requestsPerPull: 100 }
  );
  assert.deepEqual(ofKind(output.records, "wear_time"), [
    {
      date: ago(1),
      kind: "wear_time",
      origin: { app: "fitbit", device: "Fitbit Air" },
      type: "daily",
      value: 2,
    },
  ]);
  assert.ok(
    (output.complete ?? []).some(
      (each) => each.of === "daily" && each.kind === "wear_time"
    )
  );
});

await test("days whose steps took more than one answer get no wear time", async () => {
  const many = Array.from({ length: 150 }, (_, minute) =>
    steps(
      new Date(Date.parse(at(1, "06:00:00")) + minute * 60_000)
        .toISOString()
        .replace(".000Z", "Z")
    )
  );
  // One request an answer: the day's 150 minutes take two answers, whatever is tried.
  const { outputs } = await drain(
    { points: { steps: many } },
    { tuned: { pageSize: 100, requestsPerPull: 1 } }
  );
  assert.deepEqual(
    outputs.flatMap((each) => ofKind(each.records, "wear_time")),
    []
  );
  // Read whole in one answer, the same minutes are 150 worn minutes.
  const whole = await pulled({ points: { steps: many } }, undefined, {
    pageSize: 100,
    requestsPerPull: 100,
  });
  assert.deepEqual(valuesOf(whole.output.records, "wear_time"), [150]);
});

await test("samples come in the kind's own unit with their offset", async () => {
  const records = await everything();
  assert.deepEqual(
    { ...sampleOf(records, "weight"), key: undefined },
    {
      key: undefined,
      kind: "weight",
      offset: 60,
      origin: { app: "fitbit" },
      start: at(1, "06:30:00"),
      type: "sample",
      value: 72.5,
    }
  );
  const metres = sampleOf(records, "distance");
  assert.equal(metres.value, 31.25);
  assert.equal(metres.end, at(1, "07:06:00"));
  assert.equal(sampleOf(records, "height").value, 1.82);
  const heart = sampleOf(records, "heart_rate");
  assert.equal(heart.value, 72);
  assert.equal(heart.offset, -240);
  assert.equal(heart.key, `heart-rate/hr-${Date.parse(at(1, "08:00:00"))}`);
  assert.equal(sampleOf(records, "active_minutes").value, 2);
  assert.deepEqual(
    [...valuesOf(records, "hrv_rmssd"), ...valuesOf(records, "hrv_sdnn")],
    [41.5, 52.25]
  );
});

await test("daily values come as the day's own records", async () => {
  const records = await everything();
  assert.deepEqual(
    ofKind(records, "resting_heart_rate").map((each) => ({
      ...each,
      origin: undefined,
    })),
    [
      {
        date: ago(1),
        kind: "resting_heart_rate",
        origin: undefined,
        type: "daily",
        value: 58,
      },
    ]
  );
  const [deviation] = valuesOf(records, "skin_temperature_deviation");
  assert.ok(deviation !== undefined && Math.abs(deviation - 0.5) < 1e-9);
  assert.deepEqual(ofKind(records, "total_energy"), [
    { date: ago(1), kind: "total_energy", type: "daily", value: 2310 },
  ]);
});

await test("a night keeps its stages, seconds per stage and Google's own numbers", async () => {
  const { output } = await pulled(
    { points: { sleep: recent.sleep } },
    undefined,
    { requestsPerPull: 100 }
  );
  const night = output.records.find((each) => each.type === "sleep");
  assert.ok(night?.type === "sleep");
  assert.equal(night.key, "sleep/made-up-night-0001");
  assert.equal(night.start, at(2, "20:57:30"));
  assert.equal(night.offset, 0);
  assert.deepEqual(night.stage_seconds, {
    // Fitbit's RESTLESS minutes count as awake.
    awake: (56 + 2) * 60,
    deep: 114 * 60,
    light: 198 * 60,
    rem: 94 * 60,
  });
  assert.deepEqual(
    night.stages.map((each) => each.stage),
    ["awake", "light", "deep", "rem", "awake", "light"]
  );
  assert.equal(night.details?.minutesAsleep, 407);
  assert.equal(night.details?.mainSleep, 1);
  assert.equal(night.details?.nap, 0);
  assert.equal(night.details?.["stagesSummary.DEEP.count"], 10);
});

await test("a night across a time-zone change keeps the offset of the day it ended on", async () => {
  const night = sleep("1", at(2, "20:57:30"), FITBIT_AIR, "-18000s");
  night.sleep.interval.endUtcOffset = "3600s";
  const { output } = await pulled({ points: { sleep: [night] } }, undefined, {
    requestsPerPull: 100,
  });
  const kept = output.records.find((each) => each.type === "sleep");
  assert.ok(kept?.type === "sleep");
  assert.equal(kept.offset, 60);
});

await test("an exercise becomes a workout in metres and kilocalories", async () => {
  const { output } = await pulled(
    { points: { exercise: recent.exercise } },
    undefined,
    { requestsPerPull: 100 }
  );
  const workout = output.records.find((each) => each.type === "workout");
  assert.deepEqual(workout, {
    activity: "walking",
    details: { activeDurationSeconds: 900, activeZoneMinutes: 0 },
    distance: 1609.344,
    end: at(1, "11:15:00"),
    energy: 17,
    heart_rate_average: 81,
    key: "exercise/made-up-workout-0001",
    offset: -300,
    origin: { app: "fitbit" },
    start: at(1, "11:00:00"),
    steps: 2038,
    type: "workout",
  });
});

await test("backfill walks back through history, skips empty months and ends with more false", async () => {
  const data = {
    points: {
      ...recent,
      // Apple Health's three months, copied in long before the Fitbit Air.
      steps: [
        ...recent.steps,
        steps(at(200, "12:00:00"), 5000, APPLE_HEALTH),
        steps(at(201, "12:00:00"), 6000, APPLE_HEALTH),
        steps(at(290, "12:00:00"), 7000, APPLE_HEALTH),
      ],
      weight: [
        ...recent.weight,
        weight(at(250, "07:00:00"), 80_000, APPLE_HEALTH),
      ],
    },
    totals: { [ago(200)]: 2100, [ago(290)]: 2200, [ago(1)]: 2310 },
  };
  let cursor: string | undefined;
  const all: HealthRecord[] = [];
  let pulls = 0;
  let requests = 0;
  let more = true;
  while (more) {
    // oxlint-disable-next-line no-await-in-loop -- each pull goes on from the last one's cursor.
    const { output, sent } = await pulled(data, cursor, {
      requestsPerPull: 10,
    });
    all.push(...output.records);
    requests += sent.length;
    ({ cursor, more } = output);
    pulls += 1;
    assert.ok(sent.length <= 10);
    assert.ok(pulls < 50, "the backfill ends");
  }
  const old = all.filter(
    (each) =>
      "origin" in each && each.origin?.app === "health_kit/com.apple.Health"
  );
  // The pull that finishes history reads the recent days again too: keys say what is distinct.
  const keys = (kind: string) =>
    new Set(ofKind(old, kind).map((each) => ("key" in each ? each.key : "")));
  assert.equal(keys("steps").size, 4);
  assert.equal(keys("weight").size, 1);
  // Months of empty days cost nothing: two passes over the recent days (the first, and the one
  // in the pull that finishes history), each a request per type and a roll-up for each of its
  // four days, one request per type below them, and roll-ups of total calories from the
  // frontier down to the oldest day seen.
  const pass = 4 * (PULLED.length + 1);
  const rollUps = Math.ceil((290 - 2) / 14);
  assert.equal(requests, 2 * pass + PULLED.length + rollUps);
  assert.ok(
    ofKind(all, "total_energy").some(
      (each) => "date" in each && each.date === ago(290)
    )
  );
  const parsed = readCursor(cursor);
  assert.ok(parsed?.accounts.personal !== undefined);
  assert.equal(backfillLeft(parsed.accounts.personal), 0);

  // Once history is done, every pull reads the recent days again and is done.
  const again = await pulled(data, cursor, { requestsPerPull: 100 });
  assert.equal(again.output.more, false);
  assert.equal(again.sent.length, pass);
  assert.ok((again.output.complete ?? []).length > 0);
});

await test("a page of history with no points but a page token is read on", async () => {
  const data = { points: { steps: [steps(at(100, "12:00:00"), 5000)] } };
  // Google may answer a filtered page empty and still have more: AIP-158 allows it.
  const { outputs } = await drain(data, {
    first: (sent) =>
      sent.path.endsWith("/steps/dataPoints") &&
      sent.query?.pageToken === undefined &&
      !String(sent.query?.filter).includes(">=")
        ? { body: { dataPoints: [], nextPageToken: "0" }, status: 200 }
        : undefined,
    tuned: { requestsPerPull: 100 },
  });
  assert.deepEqual(
    valuesOf(
      outputs.flatMap((each) => each.records),
      "steps"
    ),
    [5000]
  );
});

await test("history stops at the backfillFrom setting", async () => {
  const data = {
    points: {
      steps: [steps(at(40, "12:00:00"), 10), steps(at(400, "12:00:00"), 20)],
    },
  };
  let cursor: string | undefined;
  const all: HealthRecord[] = [];
  for (let pulls = 0; pulls < 10; pulls += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each pull goes on from the last one's cursor.
    const { output, sent } = await pulled(data, cursor, {
      backfillFrom: ago(100),
      requestsPerPull: 60,
    });
    all.push(...output.records);
    ({ cursor } = output);
    // The backfill's requests are the ones below the frontier, the pass's first day.
    const below = sent.find((each) => {
      const before = /< "(?<day>[^"]+)"/u.exec(String(each.query?.filter))
        ?.groups?.day;
      return (
        each.path.endsWith("/steps/dataPoints") &&
        before !== undefined &&
        before <= ago(2)
      );
    });
    if (below !== undefined) {
      assert.match(
        String(below.query?.filter),
        new RegExp(`>= "${ago(100)}"`, "u")
      );
    }
    if (!output.more) {
      break;
    }
  }
  assert.deepEqual(
    ofKind(all, "steps").map((each) =>
      "value" in each ? each.value : undefined
    ),
    [10]
  );
});

await test("an unreadable cursor starts again from the beginning", async () => {
  const { output } = await pulled(
    { points: { weight: recent.weight } },
    "not a cursor",
    { requestsPerPull: 100 }
  );
  assert.equal(ofKind(output.records, "weight").length, 1);
});

const minutes = (
  day: number,
  count: number,
  make: (at: string, index: number) => Json
) =>
  Array.from({ length: count }, (_, index) =>
    make(
      new Date(Date.parse(at(day, "00:00:00")) + index * 10_000)
        .toISOString()
        .replace(".000Z", "Z"),
      index
    )
  );

await test("a day with more points than a page is read on with Google's page token", async () => {
  const data = {
    points: {
      "heart-rate": minutes(10, 250, (moment, index) =>
        heartRate(moment, 60 + (index % 40))
      ),
    },
  };
  let cursor: string | undefined;
  const keys = new Set<string>();
  for (let pulls = 0; pulls < 20; pulls += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each pull goes on from the last one's cursor.
    const { output } = await pulled(data, cursor, {
      pageSize: 100,
      requestsPerPull: 30,
    });
    for (const record of ofKind(output.records, "heart_rate")) {
      keys.add("key" in record ? record.key : "");
    }
    ({ cursor } = output);
    if (!output.more) {
      break;
    }
  }
  assert.equal(keys.size, 250);
});
