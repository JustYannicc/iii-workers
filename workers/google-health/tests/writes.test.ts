// The logs refuse with NotOffered and send nothing; the requests they would send are built in
// Google's shapes and units. The functions the API lacks refuse the same way.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { NotOffered } from "health/backend";
import { call, eventText, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  community,
  logExercise,
  logFood,
  logMeasurement,
  logMindfulness,
  logMood,
  logOvulationTest,
  logPeriod,
  logSleep,
  logSymptoms,
  logWater,
  readiness,
  sendToFriends,
  sharing,
  sleepScore,
  stress,
} from "../src/contracts.ts";
import { logRequest, logsLive } from "../src/logs.ts";
import { REFUSALS } from "../src/refusals.contracts.ts";
import { refusalsLive } from "../src/refusals.ts";
import { LOG_REASON } from "../src/writes.contracts.ts";
import { offsetOf } from "../src/writes.ts";
import { standIn, watched } from "./harness.ts";

/** Each refusal, by its function's id. */
const byId = new Map<string, { readonly reason: string }>(
  Object.values(REFUSALS).map((each) => [each.id, each])
);

test("an offset is written as Google's seconds", () => {
  assert.equal(offsetOf("2026-12-10T07:00:00+01:00"), "3600s");
  assert.equal(offsetOf("2026-12-10T07:00:00-05:00"), "-18000s");
  assert.equal(offsetOf("2026-12-10T07:00:00+05:30"), "19800s");
  assert.equal(offsetOf("2026-12-10T07:00:00Z"), "0s");
  assert.equal(offsetOf("2026-12-10T07:00:00-00:00"), "0s");
});

test("a weigh-in's request is a hand-entered weight in grams at its own offset", () => {
  assert.deepEqual(
    logRequest.measurement({
      account: "personal",
      at: "2026-12-10T07:00:00+01:00",
      notes: "after the run",
      type: "weight",
      value: 72.5,
    }),
    {
      body: {
        dataSource: { recordingMethod: "MANUAL" },
        weight: {
          notes: "after the run",
          sampleTime: {
            physicalTime: "2026-12-10T06:00:00.000Z",
            utcOffset: "3600s",
          },
          weightGrams: 72_500,
        },
      },
      type: "weight",
    }
  );
});

test("body fat and height go in their own fields and units", () => {
  const fat = logRequest.measurement({
    at: "2026-12-10T07:00:00Z",
    type: "body-fat",
    value: 18.5,
  });
  assert.equal(fat.type, "body-fat");
  assert.deepEqual(fat.body, {
    bodyFat: {
      percentage: 18.5,
      sampleTime: { physicalTime: "2026-12-10T07:00:00.000Z", utcOffset: "0s" },
    },
    dataSource: { recordingMethod: "MANUAL" },
  });
  const tall = logRequest.measurement({
    at: "2026-12-10T07:00:00Z",
    type: "height",
    value: 1.82,
  });
  assert.equal(tall.type, "height");
  assert.deepEqual(tall.body, {
    dataSource: { recordingMethod: "MANUAL" },
    height: {
      heightMillimeters: "1820",
      sampleTime: { physicalTime: "2026-12-10T07:00:00.000Z", utcOffset: "0s" },
    },
  });
});

test("a workout's request has its interval at both offsets and its totals in Google's units", () => {
  const { body, type } = logRequest.exercise({
    activity: "RUNNING",
    distance_metres: 5000,
    end: "2026-12-10T07:40:00-05:00",
    energy_kcal: 410,
    heart_rate_average: 151.4,
    start: "2026-12-10T07:05:00-05:00",
    steps: 5200,
  });
  assert.equal(type, "exercise");
  assert.deepEqual(body.exercise, {
    activeDuration: "2100s",
    displayName: "RUNNING",
    exerciseType: "RUNNING",
    interval: {
      endTime: "2026-12-10T12:40:00.000Z",
      endUtcOffset: "-18000s",
      startTime: "2026-12-10T12:05:00.000Z",
      startUtcOffset: "-18000s",
    },
    metricsSummary: {
      averageHeartRateBeatsPerMinute: "151",
      caloriesKcal: 410,
      distanceMillimeters: 5_000_000,
      steps: "5200",
    },
  });
});

test("an exercise type that is not Google's spelling is refused before anything is sent", async () => {
  const { run, sent } = standIn({});
  const result = await run(
    call(logExercise, {
      activity: "running",
      end: "2026-12-10T07:40:00Z",
      start: "2026-12-10T07:05:00Z",
    })
  );
  assert.ok(result._tag === "Failure");
  assert.notEqual(result.failure._tag, "NotOffered");
  assert.equal(sent.length, 0);
});

test("a night's request has its stages, or one asleep span without them", () => {
  const staged = logRequest.sleep({
    end: "2026-12-10T06:30:00+01:00",
    stages: [
      {
        end: "2026-12-10T01:00:00+01:00",
        stage: "light",
        start: "2026-12-09T23:00:00+01:00",
      },
      {
        end: "2026-12-10T06:30:00+01:00",
        stage: "deep",
        start: "2026-12-10T01:00:00+01:00",
      },
    ],
    start: "2026-12-09T23:00:00+01:00",
  });
  assert.equal(staged.type, "sleep");
  assert.equal(staged.body.sleep.type, "STAGES");
  assert.deepEqual(
    staged.body.sleep.stages.map((each) => each.type),
    ["LIGHT", "DEEP"]
  );
  const plain = logRequest.sleep({
    end: "2026-12-10T06:30:00Z",
    start: "2026-12-09T23:00:00Z",
  });
  assert.equal(plain.body.sleep.type, "CLASSIC");
  assert.deepEqual(
    plain.body.sleep.stages.map((each) => each.type),
    ["ASLEEP"]
  );
});

const AT = "2026-12-10T08:00:00+01:00";

/** Every log, called with what a person would log. */
const LOGS = [
  call(logMeasurement, { at: AT, type: "weight", value: 72.5 }),
  call(logExercise, { activity: "RUNNING", end: AT, start: AT }),
  call(logSleep, { end: AT, start: AT }),
  call(logFood, { at: AT, name: "Porridge" }),
  call(logWater, { at: AT, millilitres: 250 }),
  call(logPeriod, { end: AT, start: AT }),
  call(logOvulationTest, { at: AT, result: "POSITIVE" }),
  call(logMood, { at: AT, moods: ["CALM"] }),
  call(logSymptoms, { at: AT, symptoms: ["HEADACHE"] }),
  call(logMindfulness, { end: AT, start: AT }),
];

test("every log refuses with NotOffered and the Google Health app, and sends nothing", async () => {
  assert.equal(LOGS.length, Object.keys(logRequest).length);
  const { run, sent } = standIn({});
  const results = await Promise.all(LOGS.map(async (each) => await run(each)));
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      JSON.stringify(result)
    );
    assert.equal(result.failure.provider, "google-health");
    assert.match(result.failure.capability, /^logging /u);
    assert.match(result.failure.reason, /real Google account/u);
    assert.match(result.failure.route, /Google Health app/u);
  }
  assert.equal(sent.length, 0);
});

test("what the API lacks is refused with NotOffered and the route, and nothing is sent", async () => {
  assert.equal(refusalsLive.length, Object.keys(REFUSALS).length);
  const { run, sent } = standIn({}, {});
  for (const contract of [readiness, sleepScore, stress]) {
    // oxlint-disable-next-line no-await-in-loop -- one refusal after another, on one stand-in.
    const result = await run(call(contract, {}));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      contract.id
    );
    assert.equal(result.failure.provider, "google-health");
    assert.match(result.failure.route, /Google Health app/u);
    assert.match(result.failure.message, /^google-health does not offer /u);
  }
  assert.equal(sent.length, 0);
});

test("a send refuses with NotOffered before asking anyone, and sends nothing", async () => {
  const { run, sent } = standIn({});
  const results = await Promise.all(
    [community, sendToFriends, sharing].map(
      async (contract) => await run(call(contract, {}))
    )
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      JSON.stringify(result)
    );
    assert.equal(result.failure.provider, "google-health");
    assert.match(result.failure.route, /Google Health app/u);
  }
  assert.equal(sent.length, 0);
  for (const contract of [community, sendToFriends, sharing]) {
    assert.equal(contract.onBehalf, "sends");
    assert.equal(contract.refuses, byId.get(contract.id)?.reason);
  }
});

test("a log's wide event says why it refused, never the value or the time", async () => {
  const { events, run } = watched({});
  await run(
    call(logMeasurement, {
      at: "2026-12-10T07:00:00+01:00",
      type: "weight",
      value: 72.5,
    })
  );
  await Effect.runPromise(
    waitFor("the log's wide event", () =>
      events.some((each) =>
        JSON.stringify(each).includes(
          JSON.stringify({ refused: LOG_REASON }).slice(1, -1)
        )
      )
    )
  );
  const text = eventText(events);
  for (const secret of ["72.5", "72500", "2026-12-10T07:00", "06:00:00"]) {
    assert.ok(!text.includes(secret), `${secret} reached a wide event`);
  }
});

test("every write that refuses says why in its contract, so only refusing serves it", () => {
  const effects = new Map<string, string>(
    Object.values(REFUSALS).map((refusal) => [refusal.id, refusal.effect])
  );
  for (const { spec } of refusalsLive) {
    assert.equal(
      spec.refuses,
      effects.get(spec.id) === "read" ? undefined : byId.get(spec.id)?.reason,
      spec.id
    );
  }
  for (const { spec } of logsLive) {
    assert.equal(spec.refuses, LOG_REASON, spec.id);
  }
});
