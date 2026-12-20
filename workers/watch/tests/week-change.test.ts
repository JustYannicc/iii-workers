import assert from "node:assert/strict";

import { test } from "vitest";

import { aggregateHistory } from "../src/history.ts";
import type { Evidence } from "../src/planning.ts";
import type { WindowReading } from "../src/readings.ts";
import { compareWeeklyBurn } from "../src/week-change.ts";
import {
  day,
  minute,
  provider,
  sample,
  training,
  week,
} from "./planning-data.ts";
import {
  basis,
  hour,
  january,
  normal,
  policy,
  series,
} from "./week-change-data.ts";

const compare = (source: Evidence) => compareWeeklyBurn(source, basis);

test("the two effects explain only observed weekly quota, including idle members", () => {
  const result = compare(normal);
  assert.ok(result);
  assert.deepEqual(result, {
    unit: "tokens",
    previous: {
      from: january,
      to: january + week,
      burn: 40,
      personWeeks: 4,
      perPersonWeek: 10,
    },
    current: {
      from: january + week,
      to: normal.now,
      burn: 45,
      personWeeks: 6,
      perPersonWeek: 7.5,
    },
    delta: 5,
    enrollment: 20,
    usage: -15,
    burnGrowthPercent: 12.5,
    rateGrowthPercent: -25,
  });
  assert.deepEqual(
    compare({
      ...normal,
      policy: { ...policy, prices: training.policy.prices },
      now: normal.now + day,
      history: [...normal.history, sample(normal.now + minute, 5, 5)],
    }),
    result
  );
});

test.each([
  [0, 0, "—"],
  [0, 10, "New"],
  [10, 0, -100],
] as const)(
  "zero baseline and zero use (%i to %i)",
  (first, second, change) => {
    const result = compare(series(january, normal.now, first, second));
    assert.ok(result);
    assert.equal(result.burnGrowthPercent, change);
    assert.equal(result.rateGrowthPercent, change);
    assert.equal(result.enrollment + result.usage, second - first);
  }
);

test.each([
  { start: Date.UTC(2026, 2, 18, 23), hours: 23 },
  { start: Date.UTC(2026, 9, 14, 22), hours: 25 },
])(
  "partial Sunday enrollment uses a $hours-hour local day",
  ({ start, hours }) => {
    const to = start + 2 * week + (hours - 24) * hour;
    const source = series(start, to, 35, 28);
    const change = start + 10 * day + 6 * hour;
    const roster = {
      since: start,
      intervals: [
        { team: "one", from: start, to: change, enrolled: 5 },
        { team: "one", from: change, to: null, enrolled: 3 },
      ],
    };
    const result = compareWeeklyBurn(
      { ...source, roster },
      { ...basis, from: start, to }
    );
    assert.ok(result);
    assert.equal(result.previous.personWeeks, 5);
    assert.equal(result.current.to - result.current.from, (144 + hours) * hour);
    const exposure = (3 * 5 + (6 * 5 + (hours - 6) * 3) / hours + 3 * 3) / 7;
    assert.ok(Math.abs(result.current.personWeeks - exposure) < 1e-12);
    assert.equal(result.current.burn, 28);
    assert.equal(result.delta, -7);
    assert.equal(result.enrollment + result.usage, result.delta);
    assert.ok(Math.abs(result.enrollment - 7 * (exposure - 5)) < 1e-12);
    assert.ok(Math.abs(result.usage - (28 / exposure - 7) * exposure) < 1e-12);
  }
);

const altered = (at: number, change: Partial<WindowReading>) => ({
  ...normal,
  history: normal.history.map((row) =>
    row.at === at
      ? {
          at,
          routes: row.routes.map((route) => ({
            ...route,
            windows: route.windows.map((w, i) =>
              i === 0 ? { ...w, ...change } : w
            ),
          })),
        }
      : row
  ),
});

test("complete flags alone cannot establish comparable balances", () => {
  const missing = { ...normal, history: normal.history.slice(0, -1) };
  const aggregate = aggregateHistory({
    now: normal.now,
    periodCount: 2,
    readings: missing.history,
    enrollment: normal.roster,
    operations: normal.counters,
    providers: [],
    timezone: policy.zone,
    weekStartsOn: 4,
  });
  assert.deepEqual(
    aggregate.periods.map((p) => p.providers[provider]?.complete),
    [true, true]
  );
  assert.equal(compare(missing), undefined);
  assert.equal(
    compare({ ...normal, history: normal.history.slice(1) }),
    undefined
  );
  assert.equal(
    compare({
      ...normal,
      history: normal.history.filter((r) => r.at !== january + day),
    }),
    undefined
  );
  assert.equal(
    compare({ ...normal, counters: normal.counters.slice(1) }),
    undefined
  );
  assert.equal(
    compare({ ...normal, roster: { ...normal.roster, since: january + 1 } }),
    undefined
  );
  assert.equal(
    compare({
      ...normal,
      roster: {
        since: january,
        intervals: [{ team: "zero", from: january, to: null, enrolled: 0 }],
      },
    }),
    undefined
  );
  assert.equal(compare({ ...normal, now: normal.now - 1 }), undefined);
  assert.equal(
    compareWeeklyBurn(normal, { ...basis, from: january + day }),
    undefined
  );
  assert.equal(
    compareWeeklyBurn(normal, { ...basis, to: normal.now - week }),
    undefined
  );
});

test("quota ownership, units and limits must agree throughout both weeks", () => {
  for (const change of [
    { unit: "micros" },
    { unit: "requests" },
    { shared: true },
    { bucket: "other" },
    { limit: 120 },
    { kind: "spend" as const },
    { remaining: 101 },
    { observedAt: january - 1 },
    { resetAt: january + 2 * week - 1 },
  ]) {
    assert.equal(compare(altered(january + week, change)), undefined);
  }
  assert.equal(
    compareWeeklyBurn(normal, { ...basis, provider: "other" }),
    undefined
  );
  assert.equal(
    compareWeeklyBurn(normal, {
      ...basis,
      accounts: [
        ...basis.accounts,
        { account: "missing", bucket: "new", limit: 100 },
      ],
    }),
    undefined
  );
  assert.equal(
    compareWeeklyBurn(normal, { ...basis, unit: "requests" }),
    undefined
  );
});

test("reject an unverified opening and conflicting copies but exclude a debit at the cutoff", () => {
  for (const at of [january, january + week]) {
    assert.equal(compare(altered(at, { remaining: 98 })), undefined);
  }
  assert.deepEqual(
    compare(altered(normal.now, { remaining: 98 })),
    compare(normal)
  );
  const [opening] = normal.history;
  assert.ok(opening);
  assert.equal(
    compare({
      ...normal,
      history: [opening, ...altered(january, { remaining: 98 }).history],
    }),
    undefined
  );
  assert.deepEqual(
    compare({ ...normal, history: [opening, ...normal.history.toReversed()] }),
    compare(normal)
  );
});

test("opposing fractional effects reconcile before any display rounding", () => {
  const source = series(january, normal.now, 1, 2);
  const result = compare({
    ...source,
    roster: {
      since: january,
      intervals: [
        { team: "example", from: january, to: january + week, enrolled: 9 },
        { team: "example", from: january + week, to: null, enrolled: 3 },
      ],
    },
  });
  assert.ok(result);
  assert.ok(Math.abs(result.enrollment + 2 / 3) < 1e-14);
  assert.ok(Math.abs(result.usage - 5 / 3) < 1e-14);
  assert.equal(result.enrollment + result.usage, 1);
});

test("a changed closing balance between refills is ambiguous", () => {
  const start = Date.UTC(2026, 2, 18, 23);
  const to = start + 2 * week - hour;
  const source = series(start, to, 35, 28);
  for (const remaining of [71, 73]) {
    const history = source.history.map((row) =>
      row.at === to
        ? {
            at: to,
            routes: row.routes.map((r) => ({
              ...r,
              windows: r.windows.map((w, i) =>
                i === 0 ? { ...w, remaining } : w
              ),
            })),
          }
        : row
    );
    assert.equal(
      compareWeeklyBurn({ ...source, history }, { ...basis, from: start, to }),
      undefined
    );
  }
});

test("independent quotas add once and unrelated providers stay outside the comparison", () => {
  const history = normal.history.map(({ at, routes }) => ({
    at,
    routes: [
      ...routes,
      ...routes.map((r) => ({
        ...r,
        account: "other",
        windows: r.windows.map((w) => ({ ...w, bucket: `${w.bucket}-other` })),
      })),
      ...routes.map((r) => ({
        ...r,
        provider: "outside",
        billing: "metered" as const,
      })),
    ],
  }));
  const result = compareWeeklyBurn(
    { ...normal, history },
    {
      ...basis,
      accounts: [
        ...basis.accounts,
        { account: "other", bucket: "weekly-other", limit: 100 },
      ],
    }
  );
  assert.equal(result?.delta, 10);
  assert.equal(result?.previous.burn, 80);
  assert.equal(result?.current.burn, 90);
  assert.equal(compare({ ...normal, history }), undefined);
});

test("blocked work or conflicting quarter evidence withholds the pair", () => {
  const { counters } = normal;
  const [idle] = counters;
  assert.ok(idle);
  assert.equal(
    compare({ ...normal, counters: [...counters, idle] }),
    undefined
  );
  assert.equal(
    compare({
      ...normal,
      counters: [{ ...idle, provider, blocked: 1 }, ...counters.slice(1)],
    }),
    undefined
  );
});

test("a window observed before its refill cannot describe the new balance", () => {
  const at = january + week;
  const changed = altered(at, { observedAt: at - 1 });
  assert.equal(compare(changed), undefined);
  assert.equal(
    compare(altered(normal.now, { observedAt: normal.now - 1 })),
    undefined
  );
});

test("an unchanged rate isolates enrollment and an unchanged roster isolates usage", () => {
  const more = compare(series(january, normal.now, 30, 45));
  assert.ok(more);
  assert.equal(more.enrollment, 15);
  assert.equal(more.usage, 0);
  assert.equal(more.rateGrowthPercent, 0);
  const stable = compare({
    ...normal,
    roster: {
      since: january,
      intervals: [{ team: "example", from: january, to: null, enrolled: 4 }],
    },
  });
  assert.ok(stable);
  assert.equal(stable.enrollment, 0);
  assert.equal(stable.usage, 5);
  assert.equal(stable.rateGrowthPercent, 12.5);
});

test("an idle counter marker cannot identify a quota provider", () => {
  for (const name of ["", "  "]) {
    const history = normal.history.map((row) => ({
      ...row,
      routes: row.routes.map((route) => ({ ...route, provider: name })),
    }));
    const counters = normal.counters.map((row) => ({
      ...row,
      provider: "",
      requests: 0,
    }));
    assert.equal(
      compareWeeklyBurn(
        { ...normal, history, counters },
        { ...basis, provider: name }
      ),
      undefined
    );
  }
});

test("a skipped local date inside the pair cannot supply exposure", () => {
  const from = Date.UTC(2011, 11, 22, 10);
  const to = from + 13 * day;
  const source = series(from, to, 35, 28);
  assert.equal(
    compareWeeklyBurn(
      { ...source, policy: { ...policy, zone: "Pacific/Apia" } },
      { ...basis, from, to }
    ),
    undefined
  );
});

test("a disconnected minute withholds the pair whether it is dated at capture or at its read", () => {
  const at = january + day + 2 * hour;
  const disconnect = (offset: number): Evidence => ({
    ...normal,
    history: normal.history.map((reading) =>
      reading.at === at
        ? {
            ...reading,
            routes: reading.routes.map((r) => ({
              ...r,
              connected: false,
              healthy: false,
              observedAt: at - offset,
              windows: [],
            })),
          }
        : reading
    ),
  });
  assert.ok(normal.history.some((reading) => reading.at === at));
  assert.equal(compare(disconnect(0)), undefined);
  assert.equal(compare(disconnect(30_000)), undefined);
});
