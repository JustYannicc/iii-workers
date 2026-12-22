import assert from "node:assert/strict";

import { test } from "vitest";

import { week } from "../src/claude-inventory.ts";
import { projectCapacity } from "../src/projection.ts";
import type {
  ProjectionInput,
  ProjectionProvider,
  ProjectionReplay,
} from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { makeReplay } from "../src/replay.ts";
import { minute, start } from "./claude-data.ts";

const stages = (input: ProjectionInput, replay: ProjectionReplay) => {
  let calls = 0;
  const counted: ProjectionReplay = (request) => {
    calls += 1;
    return replay(request);
  };
  const exact = projectCapacity(input, counted);
  const afterExact = calls;
  const lower = projectCapacity(input, counted, "only");
  assert.equal(calls, afterExact, "minimum-only mode must skip replay");

  const exactRows = exact.stages.map((stage) => stage.providers[0]);
  const lowerRows = lower.stages.map((stage) => stage.providers[0]);
  assert.equal(exactRows.length, lowerRows.length);
  let compared = 0;
  for (const [index, row] of exactRows.entries()) {
    const minimum = lowerRows[index];
    assert.ok(row?.required !== null && row?.required !== undefined);
    assert.equal(minimum?.exactNotComputed, true);
    assert.equal(minimum?.required, null);
    assert.equal(minimum?.additional, null);
    assert.equal(minimum?.monthlyUsd, null);
    if (minimum?.minimumAccounts !== undefined) {
      assert.ok(minimum.minimumAccounts <= row.required);
      compared += 1;
    }
  }
  return compared;
};

const genericRoute = (at: number, weeklyUsed: number, dailyUsed: number) => ({
  provider: "generic",
  account: "a",
  model: "base",
  billing: "quota" as const,
  connected: true,
  healthy: true,
  observedAt: at,
  maxStreams: 4,
  streams: 0,
  windows: [
    {
      bucket: "weekly",
      cadence: "fixed" as const,
      kind: "quota" as const,
      unit: "tokens",
      limit: 10_000,
      remaining: 10_000 - weeklyUsed,
      reserved: 0,
      observedAt: at,
      periodMs: week,
      resetAt: start + week,
      shared: false,
    },
    {
      bucket: "daily",
      cadence: "fixed" as const,
      kind: "quota" as const,
      unit: "tokens",
      limit: 10_000,
      remaining: 10_000 - dailyUsed,
      reserved: 0,
      observedAt: at,
      periodMs: 86_400_000,
      resetAt: start + 2 * minute + (at >= start + 2 * minute ? 86_400_000 : 0),
      shared: false,
    },
  ],
});

const genericProvider = (debit: number): ProjectionProvider => ({
  provider: "generic",
  paid: 1,
  healthy: 1,
  monthlyUsdPerAccount: 25,
  fixedMonthlyUsd: 0,
  sharedCapacity: false,
  weeklyCapacityPerAccount: 10_000,
  weeklyLimits: [10_000],
  weeklyByAccount: new Map([["a", [10_000]]]),
  minimumTemplate: { account: "a" },
  healthyModels: [new Set(["base"])],
  periods: [0, 1].map((i) => ({
    complete: true,
    enrolled: 3,
    personWeeks: 3,
    burn: 3 * debit,
    peaks: [
      {
        window: "daily",
        interval: "daily-reset",
        at: start + i * week,
        enrolled: 3,
        demand: 2 * debit,
        capacityPerAccount: 10_000,
        models: ["base"],
      },
    ],
  })),
  stale: false,
  resetsAmbiguous: false,
  unknownLimit: false,
  blockedWorkUnquantified: false,
});

// The short balance refills between the first and second debits.
// The weekly balance carries all three. Holds exercise general placement.
const genericReplay = (
  provider: ProjectionProvider,
  debit: number,
  held: number
) => {
  const history: Reading[] = [0, 1, 2, 3].map((i) => {
    const at = start + i * minute;
    const observed = genericRoute(at, i * debit, (i < 2 ? i : i - 1) * debit);
    return {
      at,
      routes: [
        {
          ...observed,
          windows: observed.windows.map((window) => ({
            ...window,
            reserved: held,
          })),
        },
      ],
    };
  });
  const replay = makeReplay(provider, history, () => 3, "a");
  assert.ok(replay);
  return replay;
};

test("weekly floors never exceed exact replay across staggered resets, cumulative stages and reserves", () => {
  for (const debit of [1250, 1999, 2000, 2567, 3000]) {
    const provider = genericProvider(debit);
    for (const held of [0, 1]) {
      const replay = genericReplay(provider, debit, held);
      for (const reserve of [0, 0.07, 0.215, 0.34, 0.375]) {
        const input: ProjectionInput = {
          asOf: start + 3 * minute,
          enrolled: 3,
          teamSizes: [4, 8],
          reserve,
          otherMonthlyUsd: 0,
          providers: [provider],
        };
        assert.ok(stages(input, replay) >= 1);
      }
    }
  }
});
