// What the planner's thread knows has to reach the page: its answer, handed over
// by a real thread, read by the worker outside as the gateway asks for it.
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";

import { Effect, Layer, Redacted } from "effect";
import { largeRequests, notVerified } from "health-contract/forecast-view";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { forecastLive } from "../src/capacity-forecast.ts";
import { forecast } from "../src/contracts.ts";
import { forecastAnswer, threadRead } from "../src/forecast-thread.ts";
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

const askedBy = async (
  provider: Row,
  page: {
    readonly apart?: true;
    readonly largeRequests?: true;
    readonly minimumAccounts?: true;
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
  const thread = () =>
    new Worker(
      `const { parentPort, workerData } = require("node:worker_threads");
       parentPort.postMessage(workerData);`,
      { eval: true, workerData: { ok: true, value } }
    );
  const nowhere = Redacted.make("postgres://reader@127.0.0.1:1/postgres");
  const answer = await Effect.runPromise(
    call(forecast, { teamSizes: [], ...page }).pipe(
      Effect.provide(
        serve(forecastLive(threadRead(nowhere, thread))).pipe(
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
