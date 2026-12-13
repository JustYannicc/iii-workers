// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query of every request a call makes (each page a read goes on to),
// through connect's stand-in answering as Google Health would.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  listOrigins,
  listPoints,
  pull,
  reconcilePoints,
  rollUp,
} from "../src/contracts.ts";
import {
  exerciseRoute,
  listEcg,
  listRhythmNotifications,
} from "../src/extras.contracts.ts";
import { standIn } from "./harness.ts";

const POINTS = "/users/me/dataTypes";

/** Google's answers in order: a first page with a next one, then an empty last page. */
const twoPages = (_sent: Sent, index: number): Answer => ({
  body:
    index === 0
      ? { dataPoints: [], nextPageToken: "page 2/b" }
      : { dataPoints: [] },
  status: 200,
});

// Data types are a closed list of lowercase words and dashes, and a point's id is letters, digits,
// _ and - (PointId), so nothing in a path needs encoding; page tokens and filters go in the query.
const cases: readonly (readonly [
  string,
  Effect.Effect<unknown, unknown, IIIWorker>,
  readonly string[],
  typeof twoPages?,
])[] = [
  [
    "listing a type's points",
    call(listPoints, { data_type: "steps" }),
    [`GET /v4${POINTS}/steps/dataPoints?pageSize=100`],
  ],
  [
    "listing a type's points between two days from a page token",
    call(listPoints, {
      account: "personal",
      data_type: "steps",
      from: "2026-12-01",
      limit: 20,
      page_token: "Q3 plan/draft+a.b@example.com",
      source_family: "google-wearables",
      to: "2026-12-09",
    }),
    [
      `GET /v4${POINTS}/steps/dataPoints?dataSourceFamily=users%2Fme%2FdataSourceFamilies%2Fgoogle-wearables&filter=steps.interval.civil_start_time+%3E%3D+%222026-12-01%22+AND+steps.interval.civil_start_time+%3C+%222026-12-10%22&pageSize=20&pageToken=Q3+plan%2Fdraft%2Ba.b%40example.com`,
    ],
  ],
  [
    "listing a v4beta type's points",
    call(listPoints, { data_type: "speed" }),
    [`GET /v4beta${POINTS}/speed/dataPoints?pageSize=100`],
  ],
  [
    "listing nights",
    call(listPoints, { data_type: "sleep", from: "2026-12-01" }),
    [
      `GET /v4${POINTS}/sleep/dataPoints?filter=sleep.interval.civil_end_time+%3E%3D+%222026-12-01%22&pageSize=25`,
    ],
  ],
  [
    "reconciling a type's points",
    call(reconcilePoints, {
      data_type: "heart-rate",
      from: "2026-12-01",
      to: "2026-12-09",
    }),
    [
      `GET /v4${POINTS}/heart-rate/dataPoints:reconcile?filter=heart_rate.sample_time.civil_time+%3E%3D+%222026-12-01%22+AND+heart_rate.sample_time.civil_time+%3C+%222026-12-10%22&pageSize=100`,
    ],
  ],
  [
    "rolling a type up by day",
    call(rollUp, { data_type: "steps", from: "2026-12-01", to: "2026-12-09" }),
    [`POST /v4${POINTS}/steps/dataPoints:dailyRollUp`],
  ],
  [
    "rolling a v4beta type up by day from a page token",
    call(rollUp, {
      data_type: "speed",
      from: "2026-12-01",
      page_token: "next/page+1",
      source_family: "self-sources",
      to: "2026-12-09",
    }),
    [`POST /v4beta${POINTS}/speed/dataPoints:dailyRollUp`],
  ],
  [
    "listing where two types' points came from, the first in two pages",
    call(listOrigins, { data_types: ["steps", "weight"], from: "2026-12-08" }),
    [
      `GET /v4${POINTS}/steps/dataPoints?filter=steps.interval.civil_start_time+%3E%3D+%222026-12-08%22&pageSize=10000`,
      `GET /v4${POINTS}/steps/dataPoints?filter=steps.interval.civil_start_time+%3E%3D+%222026-12-08%22&pageSize=10000&pageToken=page+2%2Fb`,
      `GET /v4${POINTS}/weight/dataPoints?filter=weight.sample_time.civil_time+%3E%3D+%222026-12-08%22&pageSize=10000`,
    ],
    twoPages,
  ],
  [
    "listing ECG readings",
    call(listEcg, { since: "2026-12-01T00:00:00Z" }),
    [
      `GET /v4${POINTS}/electrocardiogram/dataPoints?filter=electrocardiogram.interval.start_time+%3E%3D+%222026-12-01T00%3A00%3A00.000Z%22&pageSize=10`,
    ],
  ],
  [
    "listing irregular-rhythm notifications",
    call(listRhythmNotifications, { limit: 5 }),
    [`GET /v4${POINTS}/irregular-rhythm-notification/dataPoints?pageSize=5`],
  ],
  [
    "exporting a workout's route",
    call(exerciseRoute, { id: "made-up_workout-1", partial: true }),
    [
      `GET /v4${POINTS}/exercise/dataPoints/made-up_workout-1:exportExerciseTcx?partialData=true`,
    ],
  ],
  [
    "pulling from the beginning, three requests at most",
    call(pull, {}),
    [
      `GET /v4${POINTS}/steps/dataPoints?filter=steps.interval.civil_start_time+%3E%3D+%222026-12-11%22+AND+steps.interval.civil_start_time+%3C+%222026-12-12%22&pageSize=1000`,
      `GET /v4${POINTS}/distance/dataPoints?filter=distance.interval.civil_start_time+%3E%3D+%222026-12-11%22+AND+distance.interval.civil_start_time+%3C+%222026-12-12%22&pageSize=1000`,
      `GET /v4${POINTS}/floors/dataPoints?filter=floors.interval.civil_start_time+%3E%3D+%222026-12-11%22+AND+floors.interval.civil_start_time+%3C+%222026-12-12%22&pageSize=1000`,
    ],
  ],
];

for (const [name, effect, expected, first] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = standIn({}, { requestsPerPull: 3 }, first);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
