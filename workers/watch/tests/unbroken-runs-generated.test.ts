import assert from "node:assert/strict";

import { test } from "vitest";

import type { LayoutCache } from "../src/capture-layout.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { Reading, RouteReading } from "../src/readings.ts";
import { minute, route, sample, start } from "./claude-data.ts";

const quarter = 15 * minute;
const hour = 60 * minute;
const day = 24 * hour;
const week = 7 * day;
const session = 5 * hour;
const end = start + 4 * week;
const slots = ["slot", "second", "third"] as const;

const random = (seed: number) => {
  let state = seed;
  return (n: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % n;
  };
};

interface Account {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  /** Its weekly limit refills on this day of the week. */
  readonly refill: number;
}
interface Load {
  readonly account: string;
  readonly at: number;
  readonly amount: number;
  readonly fable: boolean;
}

// Sessions follow each other every five hours, whatever the week does.
const opened = (account: Account, at: number, period: number) => {
  const origin = period === week ? account.refill * day : account.refill * hour;
  return at - ((at - start - origin + 20 * week) % period);
};
const usedBy = (
  loads: readonly Load[],
  account: Account,
  at: number,
  period: number,
  onlyFable = false
) => {
  const from = opened(account, at, period);
  let total = 0;
  for (const load of loads) {
    if (
      load.account === account.name &&
      load.at >= from &&
      load.at <= at &&
      (!onlyFable || load.fable)
    ) {
      total += load.amount;
    }
  }
  return total;
};

const roomFor = (loads: readonly Load[], account: Account, at: number) =>
  Math.min(
    10_000 - usedBy(loads, account, at, week),
    5000 - usedBy(loads, account, at, session)
  );

// Just under two minutes apart, with each week's first instant and the last
// one of every hour, where limits refill. Loads keep clear of those.
const times = (() => {
  const grid = new Set([0, 1, 2, 3, 4].map((n) => start + n * week));
  for (let at = start; at < end; at += 119_000) {
    grid.add(at);
  }
  for (let at = start + hour; at <= end; at += hour) {
    grid.add(at - 1);
  }
  return [...grid].toSorted((a, b) => a - b);
})();

const history = (seed: number, claude: boolean) => {
  const draw = random(seed);
  const joins = draw(3) === 0;
  const leaves = !joins && draw(4) === 0;
  const accounts: Account[] = slots.slice(0, 1 + draw(3)).map((name, i) => ({
    from: joins && i > 0 ? start + (1 + draw(2)) * week : start,
    name,
    refill: draw(7),
    to: leaves && i > 0 ? start + (1 + draw(2)) * week : Infinity,
  }));
  const people = Array.from({ length: 4 }, () => 3 + draw(10));
  const heat = 200 + draw(1400);
  const loads: Load[] = [];
  for (let n = 0; n < 28; n += 1) {
    const from = start + n * day;
    const team = people[Math.floor(n / 7)] ?? 3;
    for (let part = 0; part < 2; part += 1) {
      const at = from + (1 + 11 * part + draw(11)) * hour + 20 * minute;
      const amount = Math.floor((team * heat * (50 + draw(100))) / 1400);
      const [account] = accounts
        .filter((row) => row.from <= from && at < row.to)
        .toSorted((a, b) => roomFor(loads, b, at) - roomFor(loads, a, at));
      const room = account ? roomFor(loads, account, at) : 0;
      if (account && room > 0) {
        loads.push({
          account: account.name,
          amount: Math.min(amount, room),
          at,
          fable: draw(3) === 0,
        });
      }
    }
  }
  const cache: LayoutCache = new Map();
  const byAccount = Map.groupBy(loads, (load) => load.account);
  const provider = claude ? "claude" : "codex";
  const readings = times.map((at): Reading => {
    const routes = accounts.flatMap((account) => {
      if (account.from > at || at >= account.to) {
        return [];
      }
      const own = byAccount.get(account.name) ?? [];
      const used = [
        usedBy(own, account, at, session),
        usedBy(own, account, at, week),
        0,
        0,
        0,
        0,
        usedBy(own, account, at, week, true),
      ];
      const base = route(at, used, account.name, "opus");
      const windows = base.windows
        .slice(0, claude ? used.length : 2)
        .map((w, i) => {
          const period = i === 0 ? session : week;
          const limit = !claude && i === 0 ? 5000 : 10_000;
          return {
            ...w,
            limit,
            remaining: limit - (used[i] ?? 0),
            resetAt: opened(account, at, period) + period,
            ...(!claude && { unit: "tokens" as const }),
          };
        });
      return { ...base, maxStreams: 4, provider, windows };
    });
    if (claude) {
      return sample(at, routes, cache);
    }
    const plain: readonly RouteReading[] = routes.map((row) => ({
      ...row,
      windows: row.windows.map(({ claudeWindow: _name, ...w }) => w),
    }));
    return { at, regular: true, routes: plain };
  });
  const input: Evidence = {
    counters: Array.from({ length: (end - start) / quarter }, (_, i) => ({
      blocked: 0,
      bucket: start + i * quarter,
      failures: 0,
      provider: "",
      requests: 0,
      throttles: 0,
    })),
    history: readings,
    now: end,
    policy: {
      annualLimit: null,
      failureRate: 0.05,
      otherMonthlyUsd: 0,
      prices: [
        {
          equivalentAccount: "slot",
          fixedMonthlyUsd: 0,
          monthlyUsdPerAccount: 25,
          priceAsOf: end,
          provider,
        },
      ],
      reserve: 0.2,
      weekStartsOn: 1,
      zone: "UTC",
    },
    roster: {
      intervals: people.map((enrolled, i) => ({
        enrolled,
        from: start + i * week,
        team: "team",
        to: i === 3 ? null : start + (i + 1) * week,
      })),
      since: start,
    },
  };
  return { accounts, input, provider };
};

const answer = (input: Evidence, provider: string) => {
  const { request, verify } = prepareCapacity(input, [6], false, true);
  const [dial] = gaugeView(prepareCapacity(input, [], true)).providers;
  assert.ok(dial);
  const { stages } = projectCapacity(request, verify, "exhausted");
  return {
    breach: growthBreach(request, provider, verify)?.breach === true,
    dial: "sparePercent" in dial ? dial : undefined,
    plans: stages.map((stage) => stage.providers[0]),
  };
};

const stopped = (input: Evidence, index: number, kind: number): Evidence => {
  const at = start + index * week + 3 * day;
  return kind === 0
    ? { ...input, counters: input.counters.filter((row) => row.bucket !== at) }
    : {
        ...input,
        history: input.history.filter(
          (row) => row.at <= at || row.at >= at + 20 * minute
        ),
      };
};

const since = (input: Evidence, index: number): Evidence => {
  const from = start + index * week;
  return {
    ...input,
    counters: input.counters.filter((row) => row.bucket >= from),
    history: input.history.filter((row) => row.at >= from),
    roster: { intervals: input.roster.intervals.slice(index), since: from },
  };
};

const seen = {
  bounds: 0,
  days: new Set<number>(),
  dials: 0,
  joined: 0,
  larger: 0,
  left: 0,
  warnings: 0,
};

// A stop can only hide something. Compare each generated history with the
// same history after a stop in one of its weeks.
test.each([
  { claude: false, seed: 15_838 },
  { claude: true, seed: 31_676 },
  { claude: false, seed: 79_190 },
  { claude: false, seed: 87_109 },
  { claude: false, seed: 102_947 },
  { claude: false, seed: 110_866 },
  { claude: true, seed: 174_218 },
  { claude: false, seed: 182_137 },
  { claude: false, seed: 190_056 },
])(
  "a stop is never stricter nor silently milder, seed $seed",
  ({ claude, seed }) => {
    const { accounts, input, provider } = history(seed, claude);
    for (const { refill } of accounts) {
      seen.days.add(refill);
    }
    seen.joined += Number(accounts.some((row) => row.from > start));
    seen.left += Number(accounts.some((row) => row.to < end));
    const full = answer(input, provider);
    const index = seed % 4;
    const after = answer(stopped(input, index, seed % 2), provider);
    for (const [i, plan] of after.plans.entries()) {
      // Never an exact count while a week is missing.
      assert.equal(plan?.required, null);
      const count = full.plans[i]?.required;
      const minimum = plan.minimumAccounts;
      if (minimum !== undefined && count !== null && count !== undefined) {
        assert.ok(minimum <= count, `${minimum} > ${count}`);
        seen.bounds += 1;
        seen.larger += Number(minimum > 1);
      }
    }
    if (after.dial) {
      assert.equal(after.dial.upperBound, true);
      if (full.dial) {
        assert.ok(after.dial.sparePercent >= full.dial.sparePercent);
        assert.ok(after.dial.additional <= full.dial.additional);
        seen.dials += 1;
      }
    }
    if (after.breach) {
      // The full history has no answer if an account joined or left. Then
      // the same planner has to warn for the weeks after the stop alone.
      const counted = full.plans[0]?.required !== null;
      const alone = counted ? full : answer(since(input, index + 1), provider);
      assert.equal(alone.breach, true);
      seen.warnings += 1;
    }
  }
);

test("the fixed seeds reach every kind of history and answer", () => {
  assert.deepEqual(
    { ...seen, days: seen.days.size },
    {
      bounds: 12,
      days: 7,
      dials: 6,
      joined: 2,
      larger: 7,
      left: 1,
      warnings: 1,
    }
  );
});
