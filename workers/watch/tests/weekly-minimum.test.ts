import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { ForecastView } from "health-contract/forecast-view";
import { test } from "vitest";

import { published } from "../src/capacity-forecast.ts";
import {
  projectCapacity,
  usageOf,
  weeklyShortfall,
} from "../src/projection.ts";
import type {
  ProjectionInput,
  ProjectionProvider,
  ProjectionReplay,
} from "../src/projection.ts";
import { enoughEnrolled, minimumTemplate } from "../src/weekly-minimum.ts";
import { route, start } from "./claude-data.ts";

const input = (
  burn: number,
  overrides: Partial<ProjectionProvider> = {}
): ProjectionInput => ({
  asOf: 10_000,
  enrolled: 5,
  teamSizes: [1000],
  reserve: 0,
  otherMonthlyUsd: 0,
  providers: [
    {
      provider: "weekly",
      paid: 1,
      healthy: 1,
      monthlyUsdPerAccount: 10,
      fixedMonthlyUsd: 0,
      sharedCapacity: false,
      weeklyCapacityPerAccount: 100,
      minimumTemplate: { account: "a" },
      stale: false,
      resetsAmbiguous: false,
      unknownLimit: false,
      blockedWorkUnquantified: false,
      periods: [0, 1].map(() => ({
        burn,
        complete: true,
        enrolled: 5,
        personWeeks: 5,
        peaks: [],
      })),
      ...overrides,
    },
  ],
});

const unused: ProjectionReplay = () => {
  throw new Error("Unexpected placement trial");
};

const minimum = (request: ProjectionInput) =>
  projectCapacity(request, unused, "only").stages.at(-1)?.providers[0]
    ?.minimumAccounts;

test("every requested size sees one rounded weekly rate, including after a change of enrolment", () => {
  // 50 and 99.9 per week over five people both fall in [0.1, 0.2).
  for (const enrolled of [4, 5, 6]) {
    for (const added of [51, 100, 249, 500, 999, 1000]) {
      const at = (burn: number) =>
        minimum({ ...input(burn), enrolled, teamSizes: [added] });
      assert.equal(at(49.99), undefined);
      assert.equal(at(50), Math.ceil((enrolled + added) / 10));
      assert.equal(at(99.9), at(50));
      assert.equal(at(100), Math.ceil((enrolled + added) / 5));
    }
  }
  assert.equal(minimum({ ...input(100), enrolled: 2 }), undefined);
});

const timeline = (resume: number) => ({
  since: 0,
  intervals: [
    { team: "a", from: 0, to: null, enrolled: 2 },
    { team: "b", from: 0, to: 21, enrolled: 1 },
    { team: "c", from: resume, to: null, enrolled: 3 },
  ],
});

test("a dip below three between samples suppresses the whole training window", () => {
  assert.equal(enoughEnrolled(timeline(21), 0, 60), true);
  assert.equal(enoughEnrolled(timeline(22), 0, 60), false);
  assert.equal(enoughEnrolled(timeline(22), 22, 60), true);
  assert.equal(enoughEnrolled(timeline(21), -1, 60), false);
});

test("mixed billing, missing templates, shared weeks and unverifiable inputs give no count", () => {
  const account = route(start, [0, 0]);
  const inventory = {
    at: start,
    routes: [
      account,
      { ...account, account: "b", billing: "metered" as const },
    ],
  };
  assert.equal(minimumTemplate(inventory, "claude", "a", true), undefined);
  assert.equal(
    minimumTemplate(
      { ...inventory, routes: [account] },
      "claude",
      undefined,
      true
    ),
    undefined
  );
  for (const changes of [
    { sharedCapacity: true },
    { metered: true },
    { unknownLimit: true },
    { stale: true },
    { incomparable: true },
    { resetsAmbiguous: true },
    { healthy: 0 },
    { weeklyLimits: [100], weeklyByAccount: new Map([["b", [100]]]) },
    { weeklyCapacityPerAccount: 0 },
    { blockedWorkUnquantified: true, stale: true },
  ]) {
    assert.equal(minimum(input(100, changes)), undefined);
  }
});

test("the reference account supplies only its own allowance after reserve", () => {
  const request = input(150, {
    healthy: 2,
    paid: 2,
    weeklyLimits: [100, 300],
    weeklyByAccount: new Map([
      ["a", [100]],
      ["b", [300]],
    ]),
  });
  // 30 units per person at 25 people, 75% usable. Six more copies of a.
  assert.equal(minimum({ ...request, reserve: 0.25, teamSizes: [20] }), 8);
});

test("weekly families carry across the cutoff before rounding and ignore five-hour peaks", () => {
  const [provider] = input(0).providers;
  assert.ok(provider);
  const family = (debit: number) => ({
    minimumTemplate: { account: "a", familyModels: ["base"] },
    healthyModels: [new Set(["base"])],
    periods: provider.periods.map((period, i) => ({
      ...period,
      peaks: [true, false].map((weekly) => ({
        weekly,
        models: ["base"],
        enrolled: 5,
        at: i,
        interval: "interval",
        crossing: "same-cycle",
        window: weekly ? "family" : "session",
        demand: weekly ? debit : 100,
        capacityPerAccount: 100,
      })),
    })),
  });
  // Two parts of 25 / 5 together make one tenth of the weekly allowance.
  assert.equal(minimum(input(0, family(24))), undefined);
  assert.equal(minimum(input(0, family(25))), 101);
  assert.equal(minimum(input(0, family(49))), 101);
  assert.equal(minimum(input(0, family(50))), 201);
  assert.equal(
    minimum(
      input(0, {
        ...family(25),
        minimumTemplate: { account: "b", familyModels: ["other"] },
      })
    ),
    undefined
  );
});

test("only exhaustion at paid plus 256 publishes a minimum alongside review", () => {
  const request = input(500);
  const [provider] = request.providers;
  assert.ok(provider);
  const verify: ProjectionReplay = (trial) => {
    const gap = weeklyShortfall(
      usageOf(trial),
      provider,
      trial.reserve,
      provider,
      trial.accountCount - provider.paid
    );
    assert.ok(gap !== null);
    return { feasible: gap === 0, weeklyGap: gap, peakGap: 0, bindingAt: null };
  };
  for (const extra of [255, 256, 257]) {
    const plan = { ...request, teamSizes: [extra + 1 - 5] };
    const exact = projectCapacity(plan, verify, "exhausted").stages[1]
      ?.providers[0];
    assert.ok(exact);
    assert.equal(minimum(plan), extra + 1);
    if (extra <= 256) {
      assert.equal(exact.required, extra + 1);
      assert.ok(!("minimumAccounts" in exact));
      assert.ok(!("exactNotComputed" in exact));
    } else {
      assert.equal(exact.quality, "review");
      assert.equal(exact.minimumAccounts, 258);
      assert.equal(exact.exactNotComputed, true);
      const legacy = projectCapacity(plan, verify).stages[1]?.providers[0];
      assert.ok(
        legacy &&
          !("minimumAccounts" in legacy) &&
          !("exactNotComputed" in legacy)
      );
    }
  }
  const repeated = projectCapacity(
    { ...request, teamSizes: [253, 254] },
    verify,
    "exhausted"
  );
  assert.equal(repeated.stages[1]?.providers[0]?.minimumAccounts, 258);
  assert.equal(repeated.stages[2]?.providers[0]?.minimumAccounts, undefined);
  const blocked = projectCapacity(
    request,
    (trial) => ({ ...verify(trial), feasible: false, blocked: "template" }),
    "exhausted"
  );
  assert.equal(blocked.stages[1]?.providers[0]?.minimumAccounts, undefined);
  assert.equal(
    blocked.stages[1]?.providers[0]?.reason,
    repeated.stages[1]?.providers[0]?.reason
  );
});

test("both stages skip replay, publish no prices or usage and preserve the explicit review state", () => {
  const plan = projectCapacity(input(100), unused, "only");
  const view = Effect.runSync(published(plan, true));
  assert.ok(Schema.is(ForecastView)(view));
  for (const stage of view.stages) {
    const [row] = stage.providers;
    assert.ok(row?.exactNotComputed);
    assert.equal(row.quality, "review");
    for (const value of [
      row.required,
      row.additional,
      row.monthlyUsd,
      row.demand,
      row.baseline,
      row.weeklyGap,
      row.peakGap,
      row.bindingAt,
      stage.annualUsd,
      stage.monthEndUsd,
      stage.incrementalMonthlyUsd,
    ]) {
      assert.equal(value, null);
    }
  }
  assert.equal(view.stages[1]?.providers[0]?.minimumAccounts, 201);
  const legacy = Effect.runSync(published(plan));
  assert.ok(!JSON.stringify(legacy).includes("minimumAccounts"));
  assert.ok(!JSON.stringify(legacy).includes("exactNotComputed"));
});

test("a verified quota minimum needs no price while exact forecasts still do", () => {
  const request = input(100, {
    monthlyUsdPerAccount: null,
    fixedMonthlyUsd: null,
  });
  assert.equal(minimum(request), 201);
  const exact = projectCapacity(request, unused, "exhausted").stages[1]
    ?.providers[0];
  assert.equal(exact?.quality, "learning");
  assert.equal(exact.reason, "Monthly provider costs are incomplete");
  assert.equal(exact.minimumAccounts, undefined);
});

const covered = (burn: number, enrolled = 5) => ({
  ...input(burn, { healthy: 4, paid: 4, blockedWorkUnquantified: true }),
  enrolled,
  teamSizes: [],
});

test("rounded use covered by four paid accounts proves only one", () => {
  assert.equal(minimum(covered(50)), 1);
  assert.equal(minimum(covered(300)), 1);
  assert.equal(
    minimum({ ...input(50, { healthy: 4, paid: 4 }), teamSizes: [] }),
    1
  );
});

test("a covered rate below a tenth gives the same answer as zero", () => {
  assert.equal(minimum(covered(49.99)), undefined);
  assert.equal(minimum(covered(0)), undefined);
});

test("even a one-account floor stays hidden below three enrolled people", () => {
  assert.equal(minimum(covered(50, 2)), undefined);
});
