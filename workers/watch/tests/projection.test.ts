import assert from "node:assert/strict";

import { test } from "vitest";

import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { ProjectionInput, ProjectionReplay } from "../src/projection.ts";

const provider = (
  overrides: Partial<ProjectionInput["providers"][number]> = {}
) => ({
  provider: "synthetic",
  paid: 8,
  healthy: 8,
  monthlyUsdPerAccount: 25,
  fixedMonthlyUsd: 0,
  sharedCapacity: false,
  weeklyCapacityPerAccount: 10,
  stale: false,
  resetsAmbiguous: false,
  unknownLimit: false,
  blockedWorkUnquantified: false,
  periods: [
    {
      complete: true,
      enrolled: 5,
      personWeeks: 5,
      burn: 40,
      peaks: [
        {
          window: "rolling-5h",
          interval: "monday-10",
          at: 1000,
          enrolled: 5,
          demand: 20,
          capacityPerAccount: 100,
        },
      ],
    },
    {
      complete: true,
      enrolled: 5,
      personWeeks: 5,
      burn: 50,
      peaks: [
        {
          window: "rolling-5h",
          interval: "monday-10",
          at: 2000,
          enrolled: 5,
          demand: 25,
          capacityPerAccount: 100,
        },
      ],
    },
  ],
  ...overrides,
});

const input = (
  providerOverrides: Partial<ProjectionInput["providers"][number]> = {}
): ProjectionInput => ({
  asOf: 10_000,
  enrolled: 5,
  teamSizes: [3, 3],
  reserve: 0.2,
  otherMonthlyUsd: 100,
  providers: [provider(providerOverrides)],
});

const capacityReplay: ProjectionReplay = (request) => {
  const weeklyGap = Math.max(
    0,
    request.weeklyDemand - request.accountCount * 10 * (1 - request.reserve)
  );
  const peakResults = request.peaks.map((peak) => ({
    gap: Math.max(
      0,
      peak.demand -
        request.accountCount * peak.capacityPerAccount * (1 - request.reserve)
    ),
    at: peak.at,
  }));
  let largestPeak = { gap: 0, at: 0 };
  for (const candidate of peakResults) {
    if (candidate.gap > largestPeak.gap) {
      largestPeak = candidate;
    }
  }
  return {
    feasible: weeklyGap === 0 && largestPeak.gap === 0,
    weeklyGap,
    peakGap: largestPeak.gap,
    bindingAt: largestPeak.gap > 0 ? largestPeak.at : null,
  };
};

const peakReplay: ProjectionReplay = (request) => {
  const weeklyGap = Math.max(
    0,
    request.weeklyDemand - request.accountCount * 100 * (1 - request.reserve)
  );
  let peakGap = 0;
  let bindingAt: number | null = null;
  for (const peak of request.peaks) {
    const gap = Math.max(
      0,
      peak.demand -
        request.accountCount * peak.capacityPerAccount * (1 - request.reserve)
    );
    if (gap > peakGap) {
      peakGap = gap;
      bindingAt = peak.at;
    }
  }
  return {
    feasible: weeklyGap === 0 && peakGap === 0,
    weeklyGap,
    peakGap,
    bindingAt,
  };
};

const meterReplay: ProjectionReplay = (request) => {
  let peakGap = 0;
  let bindingAt: number | null = null;
  for (const peak of request.peaks) {
    const gap = Math.max(
      0,
      peak.demand -
        request.accountCount * peak.capacityPerAccount * (1 - request.reserve)
    );
    if (gap > peakGap) {
      peakGap = gap;
      bindingAt = peak.at;
    }
  }
  return {
    feasible: peakGap === 0,
    weeklyGap: 0,
    peakGap,
    bindingAt,
  };
};

test("replays weekly demand through cumulative cohorts and charges each addition once", () => {
  const plan = projectCapacity(input(), capacityReplay);
  assert.deepEqual(
    plan.stages.map((stage) => stage.headcount),
    [5, 8, 11]
  );
  assert.equal(plan.stages[0]?.providers[0]?.baseline, 45);
  assert.equal(plan.stages[0]?.providers[0]?.demand, 50);
  assert.equal(plan.stages[0]?.providers[0]?.additional, 0);
  assert.equal(plan.stages[1]?.providers[0]?.required, 10);
  assert.equal(plan.stages[1]?.providers[0]?.additional, 2);
  assert.equal(plan.stages[1]?.incrementalMonthlyUsd, 50);
  assert.equal(plan.stages[1]?.monthEndUsd, 350);
  assert.equal(plan.stages[2]?.providers[0]?.required, 14);
  assert.equal(plan.stages[2]?.providers[0]?.additional, 4);
  assert.equal(plan.stages[2]?.incrementalMonthlyUsd, 100);
  assert.equal(plan.stages[2]?.monthEndUsd, 450);
  assert.equal(plan.stages[2]?.annualUsd, 5400);
});

test("keeps the verified gap before adding accounts in each stage", () => {
  const plan = projectCapacity(input(), capacityReplay);
  assert.equal(plan.stages[1]?.providers[0]?.weeklyGap, 16);
  assert.equal(plan.stages[2]?.providers[0]?.weeklyGap, 30);
  assert.equal(plan.stages[2]?.providers[0]?.bindingAt, null);
});

test("retains the limiting pre-reset peak gap after a replay adds capacity", () => {
  const plan = projectCapacity(
    input({
      paid: 1,
      healthy: 1,
      weeklyCapacityPerAccount: 100,
      periods: [
        {
          complete: true,
          enrolled: 5,
          personWeeks: 5,
          burn: 40,
          peaks: [
            {
              window: "rolling-5h",
              interval: "monday-10",
              at: 1000,
              enrolled: 5,
              demand: 80,
              capacityPerAccount: 100,
            },
          ],
        },
        {
          complete: true,
          enrolled: 5,
          personWeeks: 5,
          burn: 50,
          peaks: [
            {
              window: "rolling-5h",
              interval: "monday-10",
              at: 2000,
              enrolled: 5,
              demand: 85,
              capacityPerAccount: 100,
            },
          ],
        },
      ],
    }),
    peakReplay
  );
  assert.equal(plan.stages[0]?.providers[0]?.required, 2);
  assert.equal(plan.stages[0]?.providers[0]?.peakGap, 5);
  assert.equal(plan.stages[0]?.providers[0]?.bindingAt, 2000);
});

test("marks incomplete or stale evidence as Learning without replaying candidates", () => {
  let replayCount = 0;
  const replay: ProjectionReplay = (request) => {
    replayCount += 1;
    return capacityReplay(request);
  };
  const plan = projectCapacity(
    input({
      stale: true,
      monthlyUsdPerAccount: -1,
    }),
    replay
  );
  assert.equal(plan.stages[0]?.providers[0]?.quality, "learning");
  assert.equal(plan.stages[0]?.providers[0]?.additional, null);
  assert.equal(plan.stages[0]?.monthEndUsd, null);
  assert.equal(replayCount, 0);

  const sourcePeriods = provider().periods;
  const [firstPeriod, lastPeriod] = sourcePeriods;
  assert.ok(firstPeriod);
  assert.ok(lastPeriod);
  const incomplete = projectCapacity(
    input({
      periods: [firstPeriod, { ...lastPeriod, complete: false }],
    }),
    replay
  );
  assert.equal(incomplete.stages[0]?.providers[0]?.quality, "learning");
  assert.equal(replayCount, 0);

  const invalidPrice = projectCapacity(
    input({ monthlyUsdPerAccount: -1 }),
    replay
  );
  assert.equal(invalidPrice.stages[0]?.providers[0]?.quality, "learning");
  assert.equal(
    invalidPrice.stages[0]?.providers[0]?.reason,
    "Monthly provider costs are incomplete"
  );
  assert.equal(replayCount, 0);
});

test("requires restoration or a shared-limit review before recommending capacity", () => {
  const disconnected = projectCapacity(
    input({ paid: 8, healthy: 7 }),
    capacityReplay
  );
  assert.equal(disconnected.stages[1]?.providers[0]?.quality, "review");
  assert.equal(disconnected.stages[1]?.providers[0]?.additional, null);
  assert.match(
    disconnected.stages[1]?.providers[0]?.reason ?? "",
    /Restore disconnected/u
  );

  let calls = 0;
  const sharedReplay: ProjectionReplay = (request) => {
    calls += 1;
    return { ...capacityReplay(request), feasible: false, weeklyGap: 2 };
  };
  const shared = projectCapacity(input({ sharedCapacity: true }), sharedReplay);
  assert.equal(shared.stages[0]?.providers[0]?.quality, "review");
  assert.equal(shared.stages[0]?.providers[0]?.additional, null);
  assert.equal(calls, 3);
});

test("reports growth only with complete evidence and uses the median of the three increases", () => {
  const growing = provider({
    paid: 3,
    healthy: 3,
    weeklyCapacityPerAccount: 10,
    periods: [10, 15, 20, 25].map((burn) => ({
      complete: true,
      enrolled: 5,
      personWeeks: 5,
      burn,
      peaks: [],
    })),
  });
  const report = growthBreach(
    { ...input(), providers: [growing] },
    "synthetic",
    capacityReplay
  );
  assert.equal(report?.sustainedGrowth, true);
  assert.equal(report?.medianPerPersonIncrease, 1);
  assert.equal(report?.breach, true);
  const projected = projectCapacity(
    { ...input(), teamSizes: [], providers: [growing] },
    capacityReplay
  );
  assert.equal(projected.stages[0]?.providers[0]?.demand, 30);

  const unknown = growthBreach(
    { ...input(), providers: [{ ...growing, stale: true }] },
    "synthetic",
    capacityReplay
  );
  assert.equal(unknown?.breach, false);
});

test("historical inventory affects reserve misses but leaves forward replay unchanged", () => {
  const { periods } = provider();
  const legacy = input({ paid: 1, healthy: 1 });
  const historical = input({
    paid: 1,
    healthy: 1,
    periods: periods.map((week) => ({ ...week, healthy: 8 })),
  });
  assert.deepEqual(
    projectCapacity(historical, capacityReplay),
    projectCapacity(legacy, capacityReplay)
  );
  for (const request of [legacy, historical]) {
    const result = growthBreach(request, "synthetic", capacityReplay);
    assert.ok(result);
    assert.equal(result.missedReservePeriods, 0);
    assert.equal(result.breach, false);
  }
});

test("only observed counts can establish per-account weekly or peak misses", () => {
  const { periods } = provider();
  // The first week always misses. In the second, one account covers
  // the peak but falls short of weekly demand.
  for (const [healthy, weeklyMisses, peakMisses] of [
    [undefined, 1, 1],
    [-1, 1, 1],
    [0.5, 1, 1],
    [Number.NaN, 1, 1],
    [0, 2, 2],
    [1, 2, 1],
    [8, 1, 1],
  ] as const) {
    const weeks = periods.map((week, index) => ({
      ...week,
      healthy: index === 0 ? 0 : healthy,
    }));
    const weekly = input({
      periods: weeks.map((week) => ({ ...week, peaks: [] })),
    });
    const peak = input({ periods: weeks, weeklyCapacityPerAccount: null });
    for (const [request, misses] of [
      [weekly, weeklyMisses],
      [peak, peakMisses],
    ] as const) {
      const result = growthBreach(request, "synthetic", capacityReplay);
      assert.ok(result);
      assert.equal(result.missedReservePeriods, misses);
      assert.equal(result.breach, misses === 2);
    }
  }
});

test("counts peak-window reserve misses for shared provider limits", () => {
  const constrained = provider({
    sharedCapacity: true,
    weeklyCapacityPerAccount: 1000,
    periods: [40, 50].map((burn, index) => ({
      healthy: index === 0 ? 0 : 12,
      complete: true,
      enrolled: 5,
      personWeeks: 5,
      burn,
      peaks: [
        {
          window: "shared-hourly",
          interval: "monday-10",
          at: 2000,
          enrolled: 5,
          demand: 650,
          capacityPerAccount: 100,
        },
      ],
    })),
  });
  const assessment = growthBreach(
    { ...input(), providers: [constrained] },
    "synthetic",
    () => ({
      feasible: true,
      weeklyGap: 0,
      peakGap: 0,
      bindingAt: null,
    })
  );
  assert.equal(assessment?.missedReservePeriods, 2);
  assert.equal(assessment?.breach, true);
});

test("supports metered providers without a weekly quota bound", () => {
  const plan = projectCapacity(
    input({ weeklyCapacityPerAccount: null }),
    meterReplay
  );
  assert.equal(plan.stages[0]?.providers[0]?.quality, "ready");
  assert.equal(plan.stages[0]?.providers[0]?.weeklyGap, 0);
});

test("does not run the bounded candidate search when a quota limit is unknown", () => {
  let replayCount = 0;
  const replay: ProjectionReplay = (request) => {
    replayCount += 1;
    return capacityReplay(request);
  };
  const plan = projectCapacity(input({ unknownLimit: true }), replay);
  assert.equal(plan.stages[0]?.providers[0]?.quality, "learning");
  assert.equal(replayCount, 0);
});

test("withholds totals when there are no provider observations", () => {
  const plan = projectCapacity(
    {
      ...input(),
      providers: [],
    },
    capacityReplay
  );
  assert.equal(plan.stages[0]?.providers.length, 0);
  assert.equal(plan.stages[0]?.incrementalMonthlyUsd, null);
  assert.equal(plan.stages[0]?.monthEndUsd, null);
  assert.equal(plan.stages[0]?.annualUsd, null);
});

test("treats missing enrollment as Learning", () => {
  let replayCount = 0;
  const replay: ProjectionReplay = (request) => {
    replayCount += 1;
    return capacityReplay(request);
  };
  const plan = projectCapacity(
    {
      ...input(),
      enrolled: null,
    },
    replay
  );
  assert.equal(plan.enrolled, null);
  assert.equal(plan.stages[0]?.providers[0]?.quality, "learning");
  assert.equal(
    plan.stages[0]?.providers[0]?.reason,
    "Current enrollment is unavailable"
  );
  assert.equal(plan.stages[0]?.monthEndUsd, null);
  assert.equal(replayCount, 0);
});

test("prices project usage once as cohorts grow, without recommending extra keys", () => {
  const project = input({
    metered: true,
    sharedCapacity: true,
    weeklyCapacityPerAccount: null,
    monthlyUsdPerAccount: 0,
    periods: provider().periods.map((row) => ({
      ...row,
      burn: 3_000_000,
      peaks: [],
    })),
  });
  const result = projectCapacity({ ...project, teamSizes: [5] }, (request) => ({
    feasible: request.accountCount === 8,
    bindingAt: null,
    weeklyGap: 0,
    peakGap: 0,
  }));
  assert.deepEqual(
    result.stages.map((stage) => stage.monthEndUsd),
    [113, 126]
  );
  assert.deepEqual(
    result.stages.map((stage) => stage.incrementalMonthlyUsd),
    [0, 13]
  );
  assert.deepEqual(
    result.stages.map((stage) => stage.providers[0]?.additional),
    [0, 0]
  );
});
