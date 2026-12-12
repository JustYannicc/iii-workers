// The pass of google-health::health::pull: recent days read again one day at a time and declared
// whole day by day, however many points a day has, however long the pause, and late uploads.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Answer, Sent } from "connect/testing";
import type { HealthRecord, PullOutput } from "health/contracts";

import {
  activeZoneMinutes,
  distance,
  heartRate,
  hrv,
  restingHeartRate,
  sleep,
  steps,
  walk,
  weight,
} from "../live/shapes.ts";
import type { State } from "../src/cursor.ts";
import { addDays, asJson, bodyOf } from "../src/points.ts";
import type { Json } from "../src/points.ts";
import { PULLED, TOTAL } from "../src/records.ts";
import { ago, at, drain, NOW, ofKind, pulled } from "./harness.ts";

/** The days from `days` ago up to tomorrow, oldest first. */
const daysSince = (days: number) =>
  Array.from({ length: days + 2 }, (_, index) => ago(days - index));

/** `count` points on the day `day` days ago, `every` seconds apart from midnight UTC. */
const spread = (
  day: number,
  count: number,
  every: number,
  make: (moment: string, index: number) => Json
) =>
  Array.from({ length: count }, (_, index) =>
    make(
      new Date(Date.parse(at(day, "00:00:00")) + index * every * 1000)
        .toISOString()
        .replace(".000Z", "Z"),
      index
    )
  );

const declared = (output: PullOutput, kind: string, day: string) =>
  (output.complete ?? []).some(
    (each) => each.kind === kind && each.from === day && each.to === day
  );

const onDay = (records: readonly HealthRecord[], kind: string, day: string) =>
  ofKind(records, kind).filter((each) =>
    "start" in each
      ? each.start.startsWith(day)
      : "date" in each && each.date === day
  );

/** A cursor of the one account, `personal`, whose history is done. */
const paused = (fields: Partial<State>) =>
  JSON.stringify({
    accounts: {
      personal: {
        back: {},
        done: [...PULLED.map((each) => each.type), TOTAL.type],
        frontier: ago(400),
        ...fields,
      },
    },
    v: 3,
  });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

await test("each re-read day is declared whole on its own for every type and kind", async () => {
  const { output, sent } = await pulled(
    {
      points: {
        "active-zone-minutes": [activeZoneMinutes(at(1, "07:10:00"), 2)],
        "daily-resting-heart-rate": [restingHeartRate(ago(1), 58)],
        distance: [distance(at(1, "07:05:00"), 31_250)],
        exercise: [walk("made-up-workout-0001", at(1, "11:00:00"))],
        "heart-rate": [heartRate(at(1, "08:00:00"), 72)],
        "heart-rate-variability": [hrv(at(1, "03:00:00"), 41.5, 52.25)],
        sleep: [sleep("made-up-night-0001", at(2, "20:57:30"))],
        steps: [steps(at(1, "07:05:00"), 40)],
        weight: [weight(at(1, "06:30:00"), 72_500)],
      },
    },
    undefined,
    { requestsPerPull: 100 }
  );
  const windows = output.complete ?? [];
  assert.ok(windows.every((each) => each.from === each.to));
  for (const day of daysSince(2)) {
    for (const kind of [
      "steps",
      "wear_time",
      "weight",
      "heart_rate",
      "hrv_rmssd",
      "hrv_sdnn",
      "resting_heart_rate",
      "total_energy",
    ]) {
      assert.ok(declared(output, kind, day), `${kind} on ${day}`);
    }
    for (const type of ["sleep", "workout"]) {
      assert.ok(
        windows.some(
          (each) => each.of === type && each.from === day && each.to === day
        ),
        `${type} on ${day}`
      );
    }
  }
  // Each request asks for one of the person's own days.
  const stepsAsked = sent.filter(
    (each) =>
      each.path.endsWith("/steps/dataPoints") &&
      String(each.query?.filter).includes(">=")
  );
  assert.deepEqual(
    stepsAsked.map((each) => each.query?.filter),
    // Newest first, from tomorrow (UTC, for a person east of it).
    daysSince(2)
      .toReversed()
      .map(
        (day) =>
          `steps.interval.civil_start_time >= "${day}" AND steps.interval.civil_start_time < "${addDays(day, 1)}"`
      )
  );
  const sleepAsked = sent.find((each) =>
    each.path.endsWith("/sleep/dataPoints")
  );
  assert.match(
    String(sleepAsked?.query?.filter),
    /^sleep\.interval\.civil_end_time >= /u
  );
  assert.equal(sleepAsked?.query?.pageSize, "25");
});

await test("a type's day that took more than one answer is not declared whole", async () => {
  const many = spread(1, 150, 60, (moment, index) => steps(moment, index));
  // One request an answer: the day's two pages always take two answers.
  const { outputs } = await drain(
    { points: { steps: many } },
    { tuned: { pageSize: 100, requestsPerPull: 1 } }
  );
  assert.equal(
    new Set(
      outputs.flatMap((each) =>
        onDay(each.records, "steps", ago(1)).map((record) =>
          "key" in record ? record.key : ""
        )
      )
    ).size,
    150
  );
  assert.ok(!outputs.some((each) => declared(each, "steps", ago(1))));
  // The days around it are declared.
  assert.ok(outputs.some((each) => declared(each, "steps", ago(2))));
});

/** A day worn all day: a point every minute, a third of them without a step. */
const worn = (day: number) =>
  spread(day, 1440, 60, (moment, index) =>
    steps(moment, index % 3 === 0 ? undefined : 12)
  );

await test("a worn day of 1440 step minutes and another are both declared, with their wear time", async () => {
  const { outputs } = await drain({
    points: { steps: [...worn(1), ...worn(2)] },
  });
  for (const output of outputs) {
    assert.ok(output.records.length <= 5000);
  }
  for (const day of [ago(1), ago(2)]) {
    const whole = outputs.find((each) => declared(each, "steps", day));
    assert.ok(whole !== undefined, `steps on ${day} declared`);
    assert.equal(onDay(whole.records, "steps", day).length, 1440);
    assert.ok(declared(whole, "wear_time", day), `wear time on ${day}`);
    assert.deepEqual(
      onDay(whole.records, "wear_time", day).map((each) =>
        "value" in each ? each.value : undefined
      ),
      [1440]
    );
  }
});

await test("a day of dense heart rate is declared whole once it has an answer to itself", async () => {
  // A beat every 15 seconds for most of the day: 17 pages of 300, more than is left of the
  // answer it starts in, and its last page asks only for what still fits.
  const dense = spread(1, 4900, 15, (moment, index) =>
    heartRate(moment, 60 + (index % 40))
  );
  const { outputs } = await drain(
    { points: { "heart-rate": dense } },
    { tuned: { pageSize: 300 } }
  );
  const whole = outputs.find((each) => declared(each, "heart_rate", ago(1)));
  assert.ok(whole !== undefined, "heart rate declared");
  assert.equal(onDay(whole.records, "heart_rate", ago(1)).length, 4900);
  // It was cut short once and read again from the day's start.
  assert.ok(
    outputs.reduce(
      (sum, each) => sum + onDay(each.records, "heart_rate", ago(1)).length,
      0
    ) > 4900
  );
});

await test("an answer stays under 5000 records; a day of more points than that is read on, never declared", async () => {
  const data = {
    points: {
      "heart-rate": spread(1, 6000, 10, (moment) => heartRate(moment, 70)),
    },
  };
  const { outputs } = await drain(data, { tuned: { pageSize: 5000 } });
  const keys = new Set<string>();
  for (const output of outputs) {
    assert.ok(output.records.length <= 5000);
    for (const record of ofKind(output.records, "heart_rate")) {
      keys.add("key" in record ? record.key : "");
    }
  }
  assert.equal(keys.size, 6000);
  assert.ok(!outputs.some((each) => declared(each, "heart_rate", ago(1))));
  assert.ok(outputs.some((each) => declared(each, "steps", ago(1))));
});

await test("after a pause of two months every day in between is read and declared", async () => {
  const now = NOW;
  const data = {
    points: {
      steps: [
        steps(at(59, "12:00:00"), 10),
        steps(at(30, "12:00:00"), 20),
        steps(at(3, "12:00:00"), 30),
      ],
      weight: [weight(at(45, "07:00:00"), 70_000)],
    },
  };
  const { outputs, sent } = await drain(data, {
    cursor: paused({
      lateAt: now - 60 * DAY,
      passedAt: now - 60 * DAY,
      through: ago(60),
    }),
    tuned: { requestsPerPull: 250 },
  });
  const records = outputs.flatMap((each) => each.records);
  assert.deepEqual(
    ofKind(records, "steps")
      .map((each) => ("value" in each ? each.value : 0))
      .toSorted((a, b) => a - b),
    [10, 20, 30]
  );
  assert.equal(ofKind(records, "weight").length, 1);
  for (const day of daysSince(60)) {
    assert.ok(
      sent.some(
        (each) =>
          each.path.endsWith("/steps/dataPoints") &&
          String(each.query?.filter).includes(`>= "${day}"`)
      ),
      `${day} read`
    );
    assert.ok(
      outputs.some((each) => declared(each, "steps", day)),
      `${day} declared`
    );
  }
  for (const output of outputs) {
    assert.ok((output.complete ?? []).length <= 500);
  }
});

const readDays = (sent: readonly Sent[]) =>
  new Set(
    sent.flatMap((each) =>
      each.path.endsWith("/weight/dataPoints")
        ? [
            /^[^"]*"(?<day>[^"]+)"/u.exec(String(each.query?.filter))?.groups
              ?.day,
          ]
        : []
    )
  );

await test("once a day the pass reaches back lateDays, for what a tracker uploaded late", async () => {
  const now = NOW;
  // Uploaded after the last passes over that day: five days late.
  const data = { points: { weight: [weight(at(5, "07:00:00"), 70_000)] } };
  const recent = {
    passedAt: now - HOUR,
    through: ago(0),
  };
  const late = await drain(data, {
    cursor: paused({ ...recent, lateAt: now - 2 * DAY }),
    tuned: { lateDays: 7, requestsPerPull: 250 },
  });
  assert.equal(
    ofKind(
      late.outputs.flatMap((each) => each.records),
      "weight"
    ).length,
    1
  );
  assert.ok(late.outputs.some((each) => declared(each, "weight", ago(6))));
  // Within the day it reached back, a pass reads only the last rereadDays.
  const after = await drain(data, {
    cursor: late.cursor,
    tuned: { lateDays: 7, requestsPerPull: 250 },
  });
  assert.deepEqual(
    [...readDays(after.sent)].toSorted((a, b) =>
      String(a).localeCompare(String(b))
    ),
    daysSince(2)
  );
  const early = await drain(data, {
    cursor: paused({ ...recent, lateAt: now - HOUR }),
    tuned: { lateDays: 7, requestsPerPull: 250 },
  });
  assert.equal(
    ofKind(
      early.outputs.flatMap((each) => each.records),
      "weight"
    ).length,
    0
  );
});

/** Google's roll-up answered a page at a time: first an empty page with a token. */
const pagedRollUp = (sent: Sent): Answer | undefined =>
  sent.path.endsWith(":dailyRollUp") &&
  asJson(bodyOf(sent.body))?.pageToken === undefined
    ? { body: { nextPageToken: "next", rollupDataPoints: [] }, status: 200 }
    : undefined;

await test("total calories rolled up a page at a time are read on with the page token", async () => {
  const data = {
    points: { steps: [steps(at(20, "12:00:00"), 10)] },
    totals: { [ago(1)]: 2310, [ago(20)]: 2000 },
  };
  const { outputs, sent } = await drain(data, {
    first: pagedRollUp,
    tuned: { requestsPerPull: 100 },
  });
  const whole = outputs.find((each) => declared(each, "total_energy", ago(1)));
  assert.ok(whole !== undefined);
  assert.deepEqual(onDay(whole.records, "total_energy", ago(1)), [
    { date: ago(1), kind: "total_energy", type: "daily", value: 2310 },
  ]);
  // History's roll-ups are read on too.
  assert.ok(
    outputs.some(
      (each) => onDay(each.records, "total_energy", ago(20)).length === 1
    )
  );
  assert.ok(
    sent.some(
      (each) =>
        each.path.endsWith(":dailyRollUp") &&
        asJson(bodyOf(each.body))?.pageToken === "next"
    )
  );
});
