import assert from "node:assert/strict";

import { test } from "vitest";

import type { ProjectionProvider } from "../src/projection.ts";
import { withPosition } from "../src/reading-order.ts";
import type { Reading } from "../src/readings.ts";
import { makeReplay } from "../src/replay.ts";

const provider: ProjectionProvider = {
  provider: "model-api",
  paid: 1,
  healthy: 1,
  monthlyUsdPerAccount: 10,
  fixedMonthlyUsd: 0,
  sharedCapacity: false,
  weeklyCapacityPerAccount: 100,
  periods: [],
  stale: false,
  resetsAmbiguous: false,
  unknownLimit: false,
  blockedWorkUnquantified: false,
};
const request = {
  accountCount: 1,
  sharedCapacity: false,
  headcount: 4,
  provider: provider.provider,
  weeklyDemand: 20,
  reserve: 0.2,
  peaks: [],
};

const minute = (
  at: number,
  remaining: number,
  shared = false,
  reserved = 0,
  streams = 0
): Reading => ({
  at,
  routes: [
    {
      provider: provider.provider,
      account: "a",
      billing: "quota",
      connected: true,
      healthy: true,
      observedAt: at,
      maxStreams: 2,
      streams,
      model: "base",
      windows: [
        {
          bucket: "daily",
          cadence: "fixed",
          kind: "quota",
          unit: "tokens",
          limit: 100,
          remaining,
          reserved,
          observedAt: at,
          periodMs: 86_400_000,
          resetAt: 86_400_000,
          shared,
        },
      ],
    },
  ],
});

const replayBurst = (shared: boolean) =>
  makeReplay(
    provider,
    [minute(60_000, 100, shared), minute(120_000, 50, shared)],
    () => 2,
    "a"
  );

test("replays coincident work on actual eligible routes, without cloning a shared limit", () => {
  assert.equal(replayBurst(false)?.(request).bindingAt, 120_000);
  assert.equal(
    replayBurst(false)?.({ ...request, accountCount: 2 }).feasible,
    true
  );
  assert.equal(
    replayBurst(true)?.({ ...request, accountCount: 2 }).feasible,
    false
  );
});

test("honors concurrent reservations and carries depleted balances across minutes", () => {
  for (const history of [
    [minute(60_000, 100), minute(120_000, 60, false, 45)],
    [minute(60_000, 100), minute(120_000, 95, false, 0, 2)],
    [minute(60_000, 100), minute(120_000, 70), minute(180_000, 55)],
  ]) {
    const replay = makeReplay(provider, history, () => 2);
    assert.equal(replay?.(request).feasible, false);
  }
});

test("declines replay for unknown enrollment, gaps and indistinguishable model consumption", () => {
  const first = minute(60_000, 100);
  const next = minute(120_000, 90);
  const ambiguous = {
    ...next,
    routes: [
      ...next.routes,
      ...next.routes.map((route) => ({ ...route, model: "other" })),
    ],
  };
  assert.equal(
    makeReplay(provider, [first, next], () => 0),
    undefined
  );
  assert.equal(
    makeReplay(provider, [first, minute(180_000, 90)], () => 2),
    undefined
  );
  assert.equal(
    makeReplay(provider, [first, ambiguous], () => 2),
    undefined
  );
});

test("extra inventory must have a verified equivalent route", () => {
  const replay = makeReplay(
    provider,
    [minute(60_000, 100), minute(120_000, 50)],
    () => 2
  );
  assert.equal(replay?.({ ...request, accountCount: 2 }).feasible, false);
});

test("scales small fractional bursts without rounding each up", () => {
  const replay = makeReplay(
    provider,
    [
      minute(60_000, 22),
      minute(120_000, 21),
      minute(180_000, 20),
      minute(240_000, 19),
    ],
    () => 4
  );
  assert.equal(replay?.({ ...request, headcount: 2 }).feasible, true);
});

const projectReading = (
  at: number,
  used: number,
  slotLimit: number,
  projectLimit: number
): Reading => ({
  at,
  routes: ["one", "two"].map((account) => {
    const debit = account === "one" ? used : 0;
    const common = {
      observedAt: at,
      periodMs: 86_400_000,
      resetAt: 86_400_000,
      cadence: "fixed" as const,
      reserved: 0,
    };
    return {
      provider: provider.provider,
      account,
      billing: "metered",
      connected: true,
      healthy: true,
      observedAt: at,
      maxStreams: 2,
      streams: 0,
      model: "base",
      windows: [
        {
          ...common,
          bucket: `${account}-cost`,
          shared: false,
          kind: "spend",
          unit: "micros",
          limit: slotLimit,
          remaining: slotLimit - debit,
        },
        {
          ...common,
          bucket: "total-cost",
          shared: true,
          kind: "spend",
          unit: "micros",
          limit: projectLimit,
          remaining: projectLimit - used,
        },
        {
          ...common,
          bucket: `${account}-rate`,
          shared: false,
          kind: "rate",
          unit: "requests",
          limit: 100,
          remaining: 100 - debit,
        },
        {
          ...common,
          bucket: "total-rate",
          shared: true,
          kind: "rate",
          unit: "requests",
          limit: 100,
          remaining: 100 - used,
        },
      ],
    };
  }),
});
test("enforces slot and project spend separately even when another key is available", () => {
  const metered = {
    ...provider,
    paid: 2,
    healthy: 2,
    metered: true,
    sharedCapacity: true,
    weeklyCapacityPerAccount: null,
  };
  const trial = { ...request, sharedCapacity: true, accountCount: 2 };
  for (const [slot, project, feasible] of [
    [30, 100, false],
    [100, 50, false],
    [100, 100, true],
  ] as const) {
    const replay = makeReplay(
      metered,
      [
        projectReading(60_000, 0, slot, project),
        projectReading(120_000, 30, slot, project),
      ],
      () => 2
    );
    assert.equal(replay?.(trial).feasible, feasible);
    assert.equal(replay?.({ ...trial, accountCount: 3 }).feasible, false);
  }
});

test("a retired model cannot serve projected demand from a previously complete week", () => {
  const samples = [minute(60_000, 100), minute(120_000, 80)];
  const latest = minute(180_000, 70);
  const changed = {
    ...latest,
    routes: latest.routes.map((route) => ({ ...route, model: "replacement" })),
  };
  assert.equal(
    makeReplay(provider, samples, () => 2, "a", changed),
    undefined
  );
});

test("protected positions preserve routing ties even when aliases sort in reverse", () => {
  const history = [1, 2, 3].map((step) => {
    const at = step * 60_000;
    const routes = [0, 1].flatMap((index) => {
      const short = index === 0;
      const shortBalance = step === 1 ? 10 : 2;
      const longBalance = step === 3 ? 2 : 20;
      const balance = short ? shortBalance : longBalance;
      return minute(at, balance).routes.map((r) =>
        withPosition(
          {
            ...r,
            account: (short ? "b" : "a").repeat(64),
            windows: r.windows.map((w) => ({
              ...w,
              bucket: short ? "short" : "long",
              periodMs: 600_000,
              resetAt: short ? 240_000 : 360_000,
            })),
          },
          index
        )
      );
    });
    return { at, routes };
  });
  const plan = { ...provider, paid: 2, healthy: 2 };
  const trial = { ...request, accountCount: 2, headcount: 1, reserve: 0 };
  const replay = makeReplay(plan, history, () => 1);
  assert.equal(replay?.(trial).feasible, true);
  assert.equal(
    makeReplay(plan, structuredClone(history), () => 1),
    undefined
  );
  const reversed = history.map((row) => ({
    ...row,
    routes: row.routes.map((route, i) => withPosition({ ...route }, 1 - i)),
  }));
  assert.equal(makeReplay(plan, reversed, () => 1)?.(trial).feasible, false);
});
