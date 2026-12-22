import assert from "node:assert/strict";

import { test } from "vitest";

import { withPosition } from "../src/reading-order.ts";
import { fitsIndependent } from "../src/replay-independent.ts";
import type {
  ObservedRoute,
  ObservedWindow,
  Step,
} from "../src/replay-inventory.ts";
import { admits, placement } from "../src/replay.ts";

const trial = {
  provider: "model-api",
  accountCount: 2,
  headcount: 1,
  reserve: 0,
  weeklyDemand: 0,
  sharedCapacity: false,
  peaks: [],
};

const windowAt = (
  bucket: string,
  at: number,
  resetAt: number,
  limit = 10
): ObservedWindow => ({
  bucket,
  observedAt: at,
  resetAt,
  limit,
  remaining: limit,
  periodMs: 600_000,
  shared: false,
  reserved: 0,
  kind: "quota",
  unit: "tokens",
  cadence: "fixed",
});

const route = (
  account: string,
  at: number,
  windows: readonly ObservedWindow[],
  streams = 0
): ObservedRoute => ({
  account,
  provider: trial.provider,
  model: "base",
  billing: "quota",
  connected: true,
  healthy: true,
  observedAt: at,
  streams,
  maxStreams: 3,
  windows,
});

const step = (
  at: number,
  routes: readonly ObservedRoute[],
  amounts: readonly number[],
  enrolled = 1
): Step => ({
  at,
  routes,
  enrolled,
  work: amounts.map((tokens) => ({ model: "base", amount: { tokens } })),
});

// The original selector is the oracle. Include the exact failure and the
// first rejected minute, even when an earlier fast placement succeeded.
const compare = (
  steps: readonly Step[],
  request: typeof trial,
  reference?: string
) => {
  const expected = admits(steps, request, reference, false);
  assert.deepEqual(placement(steps, request, reference, false), expected);
  assert.equal(fitsIndependent(steps, request, reference), expected === null);
  return expected === null;
};

const fits = (rank: number, streams: number) => {
  const pair = (at: number) => [
    withPosition(
      route(
        "z",
        at,
        [windowAt("early", at, at === 60_000 ? 90_000 : 150_000)],
        streams
      ),
      rank
    ),
    withPosition(route("a", at, [windowAt("late", at, 120_000)]), 1 - rank),
  ];
  return compare(
    [step(60_000, pair(60_000), [6]), step(90_000, pair(90_000), [7, 7])],
    trial
  );
};
test("the first debit must go to the slot that refills before the next two loads", () => {
  assert.equal(fits(0, 0), true);
  assert.equal(fits(1, 0), false);
  assert.equal(fits(0, 1), false);
});

const collationPair = (at: number) => [
  route("é", at, [windowAt("early", at, at === 60_000 ? 90_000 : 150_000)]),
  route("e\u0301", at, [windowAt("late", at, 120_000)]),
];
test("equal collation retains inventory order through a heap rebuild", () => {
  assert.equal(
    compare(
      [
        step(60_000, collationPair(60_000), [6]),
        step(90_000, collationPair(90_000), [7, 7]),
      ],
      trial
    ),
    true
  );
});

test("one third, one half and one sixth exactly consume the same credit", () => {
  const steps = [3, 2, 6, 6].map((n, i) => {
    const at = (i + 1) * 60_000;
    return step(at, [route("a", at, [windowAt("w", at, 600_000, 1)])], [1], n);
  });
  assert.equal(compare(steps.slice(0, 3), { ...trial, accountCount: 1 }), true);
  assert.equal(compare(steps, { ...trial, accountCount: 1 }), false);
});

const history = (seed: number) => {
  const width = 1 + (seed % 4);
  return Array.from({ length: 7 }, (_, t) => {
    const at = 60_000 * (t + 1);
    const routes = Array.from({ length: width }, (_route, i) => {
      const name = `s${i}`;
      const windows = Array.from({ length: 1 + (seed % 2) }, (_window, j) => {
        const period = 2 + ((i + j + seed) % 5);
        const end = at + (period - (t % period)) * 60_000;
        const w = windowAt(`${name}-${j}`, at, end, 16 + ((seed + i + j) % 13));
        return { ...w, remaining: w.limit - ((seed + 3 * i + j) % 5) };
      });
      return withPosition(route(name, at, windows, (i + t) % 3), width - i - 1);
    });
    const debit = 1 + ((t + seed) % 4);
    return step(
      at,
      routes,
      t === 2 ? [] : [debit, debit, 1 + (t % 2)],
      1 + ((seed + t) % 5)
    );
  });
};

test("full shares, tails, changing enrollment and cloned slots match select", () => {
  let passed = 0;
  let failed = 0;
  for (let seed = 0; seed < 48; seed += 1) {
    const steps = history(seed);
    for (const headcount of [1, 3, 7, 13]) {
      for (const extra of [0, 1, 3, 11]) {
        const request = {
          ...trial,
          headcount,
          accountCount: 1 + (seed % 4) + extra,
          reserve: seed % 3 === 0 ? 0.07 : 0.2,
        };
        if (compare(steps, request, "s0")) {
          passed += 1;
        } else {
          failed += 1;
        }
      }
    }
  }
  assert.ok(passed > 0 && failed > 0);
});

test("changes outside independent quotas restart on the general selector", () => {
  const a = route("a", 60_000, [windowAt("a", 60_000, 600_000)]);
  const b = route("b", 60_000, [windowAt("b", 60_000, 600_000)]);
  const w = windowAt("a", 90_000, 600_000);
  const first = step(60_000, [a, b], [2]);
  const changed: ObservedRoute[] = [
    { ...a, windows: [{ ...w, shared: true }] },
    { ...a, windows: [{ ...w, reserved: 1 }] },
    { ...a, windows: [{ ...w, unit: "requests" }] },
    { ...a, windows: [{ ...w, bucket: "b" }] },
    { ...a, windows: [{ ...w, limit: 12 }] },
    { ...a, windows: [w, w] },
    { ...a, billing: "metered" },
    { ...a, model: "other" },
    { ...a, streams: 3 },
    { ...a, account: "b" },
    { ...a, healthy: false },
    withPosition({ ...a }, 1),
  ];
  for (const row of changed) {
    const steps = [first, step(90_000, [row, b], [1])];
    assert.equal(fitsIndependent(steps, trial, "a"), false);
    assert.deepEqual(
      placement(steps, trial, "a", false),
      admits(steps, trial, "a", false)
    );
  }
  const collision = step(
    60_000,
    [
      a,
      route("b", 60_000, [
        windowAt(JSON.stringify(["extra", 2, "a"]), 60_000, 600_000),
      ]),
    ],
    [1]
  );
  const expanded = { ...trial, accountCount: 3 };
  assert.equal(fitsIndependent([collision], expanded, "a"), false);
  assert.deepEqual(
    placement([collision], expanded, "a", false),
    admits([collision], expanded, "a", false)
  );
});

test("coincident replay still consumes streams, projected replay does not", () => {
  const one = route("a", 60_000, [windowAt("w", 60_000, 600_000)], 2);
  const steps = [step(60_000, [one], [1, 1])];
  const request = { ...trial, accountCount: 1 };
  assert.equal(compare(steps, request), true);
  assert.deepEqual(
    placement(steps, request, undefined, true),
    admits(steps, request, undefined, true)
  );
  assert.equal(placement(steps, request, undefined, true)?.at, 60_000);
});
