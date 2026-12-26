import assert from "node:assert/strict";

import { test } from "vitest";

import { withPosition } from "../src/reading-order.ts";
import { independentPlacement } from "../src/replay-independent.ts";
import type {
  ObservedRoute,
  ObservedWindow,
  Step,
} from "../src/replay-inventory.ts";
import { admits, placementFor } from "../src/replay.ts";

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

// The original selector is the oracle, for the first rejected minute and the
// reason too. One placement serves every trial, so none may change the next.
const compareAll = (
  steps: readonly Step[],
  requests: readonly (typeof trial)[],
  reference?: string
) => {
  const fast = independentPlacement(steps, reference);
  const place = placementFor(steps, reference, false);
  return requests.map((request) => {
    const expected = admits(steps, request, reference, false);
    assert.deepEqual(place(request), expected);
    assert.deepEqual(fast(request), expected);
    return expected;
  });
};
const compare = (
  steps: readonly Step[],
  request: typeof trial,
  reference?: string
) => compareAll(steps, [request], reference)[0] === null;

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
  const seen = { failed: 0, indivisible: 0, passed: 0 };
  for (let seed = 0; seed < 48; seed += 1) {
    const requests = [1, 3, 7, 13, 60].flatMap((headcount) =>
      [0, 1, 3, 11].map((extra) => ({
        ...trial,
        accountCount: 1 + (seed % 4) + extra,
        headcount,
        reserve: seed % 3 === 0 ? 0.07 : 0.2,
      }))
    );
    for (const miss of compareAll(history(seed), requests, "s0")) {
      seen.passed += miss === null ? 1 : 0;
      seen.failed += miss === null ? 0 : 1;
      seen.indivisible += miss?.indivisible === true ? 1 : 0;
    }
  }
  assert.ok(seen.passed > 0 && seen.failed > 0);
});

// Some accounts have only a weekly limit, and only those take some of the work.
const mixed = (seed: number) => {
  const minute = 60_000;
  const week = 10_080 * minute;
  const width = 2 + (seed % 3);
  return Array.from({ length: 6 }, (_, t) => {
    const at = minute * (t + 1);
    const routes = Array.from({ length: width }, (_route, i) => {
      const name = `s${i}`;
      const weekly = {
        ...windowAt(`${name}-week`, at, at + (6 - t) * minute, 24 + (seed % 7)),
        periodMs: week,
      };
      const session = windowAt(
        `${name}-short`,
        at,
        at + (3 - (t % 3)) * minute
      );
      const plain = Math.floor(seed / 2 ** i) % 2 === 1;
      return route(name, at, plain ? [weekly] : [session, weekly]);
    });
    const work = [1 + ((seed + t) % 3), 2, 40].slice(0, t === 4 ? 3 : 2);
    return {
      ...step(at, routes, []),
      work: work.map((tokens, i) => ({
        amount: { tokens },
        model: "base",
        ...((seed + t + i) % 3 === 0 && { weeklyOnly: true }),
      })),
    };
  });
};

test("work of accounts without a short limit stops for the same reason", () => {
  const seen = { indivisible: 0, plain: 0, saturated: 0 };
  for (let seed = 0; seed < 64; seed += 1) {
    const requests = [1, 2, 5].flatMap((headcount) =>
      [0, 1, 4, 12].map((extra) => ({
        ...trial,
        accountCount: 2 + (seed % 3) + extra,
        headcount,
      }))
    );
    for (const reference of ["s0", "s1"]) {
      for (const miss of compareAll(mixed(seed), requests, reference)) {
        seen.indivisible += miss?.indivisible === true ? 1 : 0;
        seen.saturated += miss?.saturated === true ? 1 : 0;
        seen.plain +=
          miss && !miss.indivisible && miss.saturated !== true ? 1 : 0;
      }
    }
  }
  assert.ok(Math.min(...Object.values(seen)) > 0, JSON.stringify(seen));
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
    // It takes work now that no account with a shorter limit may take.
    { ...a, windows: [{ ...w, periodMs: 604_800_000 }] },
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
    assert.equal(independentPlacement(steps, "a")(trial), undefined);
    assert.deepEqual(
      placementFor(steps, "a", false)(trial),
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
  assert.equal(independentPlacement([collision], "a")(expanded), undefined);
  assert.deepEqual(
    placementFor([collision], "a", false)(expanded),
    admits([collision], expanded, "a", false)
  );
});

test("coincident replay still consumes streams, projected replay does not", () => {
  const one = route("a", 60_000, [windowAt("w", 60_000, 600_000)], 2);
  const steps = [step(60_000, [one], [1, 1])];
  const request = { ...trial, accountCount: 1 };
  assert.equal(compare(steps, request), true);
  assert.deepEqual(
    placementFor(steps, undefined, true)(request),
    admits(steps, request, undefined, true)
  );
  assert.equal(placementFor(steps, undefined, true)(request)?.at, 60_000);
});
