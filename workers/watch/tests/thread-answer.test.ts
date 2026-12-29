// What the planner's thread knows has to reach the page: its answer, handed over
// by a real thread, read by the worker outside as the gateway asks for it.
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";

import { Effect, Layer, Redacted } from "effect";
import {
  largeRequests,
  missingMinutes,
  notVerified,
  severalRequests,
} from "health-contract/forecast-view";
import type { Forecast } from "health-contract/forecast-view";
import type { Gauge, Gauges } from "health-contract/gauges";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { forecastLive } from "../src/capacity-forecast.ts";
import { forecast, gauges } from "../src/contracts.ts";
import {
  forecastAnswer,
  gaugeThread,
  threadRead,
} from "../src/forecast-thread.ts";
import { gaugesLive } from "../src/gauges.ts";
import { refusedWork } from "../src/projection.ts";
import type { Projection } from "../src/report.ts";

type Row = Projection["stages"][number]["providers"][number];
const claude: Row = {
  additional: 1,
  baseline: null,
  bindingAt: null,
  demand: null,
  healthy: 3,
  monthlyUsd: 100,
  paid: 3,
  peakGap: null,
  provider: "claude",
  quality: "ready",
  reason: null,
  required: 4,
  weeklyGap: null,
};

const nowhere = Redacted.make("postgres://reader@127.0.0.1:1/postgres");
const handingOut = (value: Forecast | Gauges) => () =>
  new Worker(
    `const { parentPort, workerData } = require("node:worker_threads");
     parentPort.postMessage(workerData);`,
    { eval: true, workerData: { ok: true, value } }
  );

const askedBy = async (
  provider: Row,
  page: {
    readonly apart?: true;
    readonly gaps?: true;
    readonly largeRequests?: true;
    readonly minimumAccounts?: true;
    readonly severalRequests?: true;
  }
) => {
  const projection: Projection = {
    asOf: 1000,
    enrolled: 5,
    stages: [
      {
        annualUsd: null,
        headcount: 5,
        incrementalMonthlyUsd: null,
        monthEndUsd: null,
        providers: [provider],
      },
    ],
  };
  const value = await Effect.runPromise(
    forecastAnswer(
      { minimumMode: "exhausted", role: "watch-forecast", teamSizes: [] },
      () => Effect.succeed(projection)
    )
  );
  const answer = await Effect.runPromise(
    call(forecast, { teamSizes: [], ...page }).pipe(
      Effect.provide(
        serve(forecastLive(threadRead(nowhere, handingOut(value)))).pipe(
          Layer.provideMerge(
            testLayer({ caller: { worker: "gateway" }, name: "watch" })
          )
        )
      )
    )
  );
  return answer.stages[0]?.providers[0];
};

test("the figures beside an account kept apart reach the page", async () => {
  const beside = { ...claude, apart: 1 };
  const shown = await askedBy(beside, { apart: true, minimumAccounts: true });
  assert.equal(shown?.apart, 1);
  assert.equal(shown.required, 4);
  // A page that doesn't know such accounts still gets no figure.
  const older = await askedBy(beside, { minimumAccounts: true });
  assert.equal(older?.required, null);
  assert.equal(older.apart, undefined);
});

test("the least that a week needs reaches the page with its reason", async () => {
  const least: Row = {
    ...claude,
    additional: null,
    exactNotComputed: true,
    minimumAccounts: 5,
    monthlyUsd: null,
    provider: "codex",
    quality: "review",
    reason: largeRequests,
    required: null,
  };
  const shown = await askedBy(least, {
    largeRequests: true,
    minimumAccounts: true,
  });
  assert.equal(shown?.minimumAccounts, 5);
  assert.equal(shown.reason, largeRequests);
  const older = await askedBy(least, { minimumAccounts: true });
  assert.equal(older?.reason, notVerified);
  assert.equal(older.minimumAccounts, undefined);
});

test("a reading no account has room for reaches the page with its reason and the least", async () => {
  const late: Row = {
    ...claude,
    additional: null,
    exactNotComputed: true,
    minimumAccounts: 5,
    monthlyUsd: null,
    quality: "review",
    reason: severalRequests,
    required: null,
  };
  const page = { largeRequests: true, minimumAccounts: true } as const;
  assert.deepEqual(
    await askedBy(late, { ...page, severalRequests: true }),
    late
  );
  const { exactNotComputed: _exact, minimumAccounts: _least, ...known } = late;
  assert.deepEqual(await askedBy(late, page), {
    ...known,
    reason: notVerified,
  });
});

const fewWeeks = "Fewer than two complete comparable periods are available";
const withoutNumber: Row = {
  ...claude,
  additional: null,
  cause: "gap",
  monthlyUsd: null,
  required: null,
};
const beforeGaps = {
  apart: true,
  largeRequests: true,
  minimumAccounts: true,
} as const;
const both = async (row: Row) =>
  [
    await askedBy(row, { ...beforeGaps, gaps: true }),
    await askedBy(row, beforeGaps),
  ] as const;

for (const row of [
  {
    ...withoutNumber,
    exactNotComputed: true,
    minimumAccounts: 3,
    quality: "review",
    reason: refusedWork,
  },
  { ...withoutNumber, quality: "learning", reason: fewWeeks },
] as const) {
  test(`missing minutes reach the page that asks, and an older one still gets: ${row.reason}`, async () => {
    const [shown, older] = await both(row);
    const { cause: _cause, ...known } = row;
    assert.deepEqual(older, known);
    assert.deepEqual(shown, { ...known, reason: missingMinutes });
  });
}

test("a signed-out account reaches every page as one to restore", async () => {
  const [shown, older] = await both({
    ...withoutNumber,
    cause: "disconnected",
    healthy: 2,
    quality: "learning",
    reason: "Quota readings are stale",
  });
  assert.equal(
    shown?.reason,
    "Restore disconnected accounts before sizing more capacity"
  );
  assert.equal(shown.quality, "review");
  assert.deepEqual(older, shown);
});

const dialsFor = async (
  providers: readonly Gauge[],
  page: { readonly gaps?: true; readonly severalRequests?: true }
) => {
  const answer = await Effect.runPromise(
    call(gauges, { accounts: true, bounds: true, ...page }).pipe(
      Effect.provide(
        serve(gaugesLive(gaugeThread(nowhere, handingOut({ providers })))).pipe(
          Layer.provideMerge(
            testLayer({ caller: { worker: "gateway" }, name: "watch" })
          )
        )
      )
    )
  );
  return answer.providers;
};

test("the dial's reason for such a reading reaches only the page that asks", async () => {
  const known = {
    observedAt: Date.now(),
    provider: "claude",
    state: "unavailable",
  } as const;
  const late: Gauge = { ...known, reason: severalRequests };
  assert.deepEqual(await dialsFor([late], { severalRequests: true }), [late]);
  assert.deepEqual(await dialsFor([late], { gaps: true }), [known]);
});

test("the dial's gap and signed-out accounts reach only the page that asks", async () => {
  const observedAt = Date.now();
  const bound: Gauge = {
    additional: 0,
    additionalAtZero: 0,
    bindingAt: null,
    bound: "weekly",
    distancePoints: 30,
    expiresAt: observedAt + 100_000,
    gap: true,
    observedAt,
    provider: "claude",
    relation: "above",
    reservePercent: 20,
    sparePercent: 50,
    state: "limited",
    upperBound: true,
    weeks: 3,
    window: "week",
  };
  const out: Gauge = {
    accounts: { measured: 3, disconnected: 1, unknown: 0 },
    observedAt,
    provider: "codex",
    state: "unavailable",
  };
  assert.deepEqual(await dialsFor([bound, out], { gaps: true }), [bound, out]);
  const { gap: _gap, ...known } = bound;
  assert.deepEqual(await dialsFor([bound, out], {}), [
    known,
    { observedAt: null, provider: "codex", state: "unavailable" },
  ]);
});
