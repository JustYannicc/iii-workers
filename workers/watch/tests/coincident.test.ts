import assert from "node:assert/strict";

import { test } from "vitest";

import { ranks, withPosition } from "../src/reading-order.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import {
  makeCoincidentReplay,
  makeReplay,
  observedReplay,
} from "../src/replay.ts";

interface Slot {
  readonly account: string;
  readonly model: string;
  readonly count?: number;
  readonly occupied?: number;
  readonly limit?: number;
  readonly healthy?: boolean;
  readonly reserved?: number;
  readonly sharedLimit?: number;
}

const x = { account: "b", model: "x" };
const y = { account: "b", model: "y" };
const spare = { account: "a", model: "y", count: 0 };
const provider = "service";
const protectedName = (account: string) =>
  (account === "a" ? "f" : "0").repeat(64);
const samples = (slots: readonly Slot[], ordered: boolean): Reading[] => {
  const positions = ranks(slots.map((slot) => ({ ...slot, provider })));
  return [1, 2, 3].map((index) => {
    const at = index * 60_000;
    const routes = slots.map((slot, i) => {
      const route: RouteReading = {
        account: ordered ? protectedName(slot.account) : slot.account,
        model: slot.model,
        provider,
        billing: "quota",
        healthy: slot.healthy ?? true,
        connected: true,
        observedAt: at,
        streams: slot.occupied ?? 0,
        maxStreams: slot.limit ?? 1,
        windows: [
          {
            bucket: slot.account + slot.model,
            unit: "requests",
            kind: "quota",
            shared: false,
            limit: 10_000,
            remaining: 10_000 - (index - 1) * (slot.count ?? 1),
            reserved: slot.reserved ?? 0,
            observedAt: at,
            periodMs: 3_600_000,
            resetAt: 3_600_000,
            cadence: "fixed",
          },
        ],
      };
      const [window] = route.windows;
      assert.ok(window);
      const current =
        slot.sharedLimit === undefined
          ? route
          : {
              ...route,
              windows: [
                ...route.windows,
                {
                  ...window,
                  bucket: "pool",
                  shared: true,
                  limit: slot.sharedLimit,
                  remaining: slot.sharedLimit - (index - 1),
                },
              ],
            };
      return ordered ? withPosition(current, positions[i] ?? 0) : current;
    });
    return { at, routes };
  });
};
const project = (
  slots: readonly Slot[],
  headcount: number,
  extras = 0,
  ordered = true,
  steps = 2,
  replayFor = makeCoincidentReplay
) => {
  const paid = new Set(slots.map((s) => s.account)).size;
  const history = samples(slots, ordered).slice(0, steps);
  const replay = replayFor(
    {
      provider,
      paid,
      healthy: paid,
      periods: [],
      weeklyCapacityPerAccount: 10_000,
      monthlyUsdPerAccount: 10,
      fixedMonthlyUsd: 0,
      sharedCapacity: false,
      stale: false,
      resetsAmbiguous: false,
      unknownLimit: false,
      blockedWorkUnquantified: false,
    },
    history,
    () => 2,
    ordered ? protectedName("b") : "b"
  );
  assert.ok(replay);
  return replay({
    provider,
    headcount,
    accountCount: paid + extras,
    sharedCapacity: false,
    reserve: 0,
    weeklyDemand: 20,
    peaks: [],
  });
};

test("each projected copy holds a stream through the step only", () => {
  for (const ordered of [true, false]) {
    assert.equal(project([x], 2, 0, ordered, 3).feasible, true);
    assert.equal(project([x], 3, 0, ordered).bindingAt, 120_000);
    assert.equal(project([x], 4, 0, ordered).bindingAt, 120_000);
    assert.equal(project([x], 4, 1, ordered, 3).feasible, true);
    assert.equal(project([x], 6, 1, ordered).bindingAt, 120_000);
    assert.equal(project([x], 6, 2, ordered).feasible, true);
  }
});

test("physical accounts share streams across models regardless of rank", () => {
  for (const ordered of [true, false]) {
    for (const pair of [
      [x, y],
      [y, x],
    ]) {
      assert.equal(project(pair, 2, 0, ordered).bindingAt, 120_000);
      assert.equal(project(pair, 2, 1, ordered).feasible, true);
      assert.equal(project(pair, 4, 1, ordered).bindingAt, 120_000);
      assert.equal(project(pair, 4, 3, ordered).feasible, true);
      assert.equal(
        project([...pair, { ...spare, healthy: false }], 2, 0, ordered)
          .bindingAt,
        120_000
      );
      assert.equal(project([...pair, spare], 2, 0, ordered).feasible, true);
    }
    assert.equal(
      project([x, { ...y, account: "a" }], 2, 0, ordered).feasible,
      true
    );
  }
});

test("existing occupancy is counted once per physical slot", () => {
  const occupied = [x, y].map((slot) => ({ ...slot, occupied: 1, limit: 3 }));
  assert.equal(project(occupied, 2).feasible, true);
  assert.equal(
    project(
      occupied.map((slot) => ({ ...slot, limit: 2 })),
      2
    ).bindingAt,
    120_000
  );
  assert.equal(project([{ ...x, occupied: 1 }], 2).feasible, false);
  assert.equal(
    observedReplay(samples([x, y], true), provider, () => 2),
    false
  );
  assert.equal(
    observedReplay(samples([x], true), provider, () => 2),
    true
  );
});

test("a two-request delta is one stress load and cannot certify observed overlap", () => {
  const aggregated = [{ ...x, count: 2 }];
  assert.equal(project(aggregated, 2).feasible, true);
  assert.equal(
    observedReplay(samples(aggregated, true), provider, () => 2),
    false
  );
});

test("later minutes release streams but retain the selector's earlier balance debits", () => {
  // The first y uses the spare. Its lower balance makes the next y take
  // the only slot capable of x, so the second burst binds in this order.
  for (const ordered of [true, false]) {
    assert.equal(project([y, x, spare], 2, 0, ordered, 3).bindingAt, 180_000);
    assert.equal(project([x, y, spare], 2, 0, ordered, 3).feasible, true);
  }
});

test("inconsistent occupancy cannot establish a feasible step", () => {
  const slots = [
    { ...x, limit: 10, occupied: 1 },
    { ...y, limit: 10, occupied: 0 },
  ];
  assert.equal(project(slots, 2).feasible, false);
  assert.equal(project(slots.toReversed(), 2).feasible, false);
});

test("the ordinary replay still uses only the observed stream count", () => {
  assert.equal(project([x, y], 2, 0, true, 2, makeReplay).feasible, true);
  assert.equal(project([x], 3, 0, false, 2, makeReplay).feasible, true);
  assert.equal(
    project([{ ...x, occupied: 1 }], 2, 0, false, 2, makeReplay).feasible,
    false
  );
});

test("added streams cannot multiply a shared quota or spend reserved units", () => {
  assert.equal(project([{ ...x, sharedLimit: 1 }], 4, 1).feasible, false);
  assert.equal(project([{ ...x, sharedLimit: 2 }], 4, 1).feasible, true);
  assert.equal(project([{ ...x, reserved: 10_000 }], 2).feasible, false);
});

test("a missing minute or a lost selector position cannot certify overlap", () => {
  const series = samples([x], true);
  assert.equal(
    observedReplay(structuredClone(series), provider, () => 2),
    false
  );
  assert.equal(
    observedReplay(
      series.filter((row) => row.at !== 120_000),
      provider,
      () => 2
    ),
    false
  );
});
