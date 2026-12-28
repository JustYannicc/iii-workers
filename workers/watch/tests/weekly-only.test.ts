import assert from "node:assert/strict";

import { test } from "vitest";

import { boundaryUsage } from "../src/boundary-usage.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { session as fiveHours, week } from "../src/claude-inventory.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { gaugeSpeed } from "../src/gauge-speed.ts";
import { pageStatus } from "../src/page-status.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import { forecast } from "../src/runway.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";

const end = start + 2 * week;
const minutes = week / minute;
const hour = 60 * minute;

interface Plan {
  readonly account: string;
  readonly session: boolean;
  /** Basis points of the week used by its end. */
  readonly spend: number;
  /** Basis points of each five hours used by their end. */
  readonly burst?: number;
}
type Provider = "claude" | "codex";

const both: Plan = { account: "a", session: true, spend: 2520, burst: 30 };
const weekly: Plan = { account: "b", session: false, spend: 2520 };
const providers = ["claude", "codex"] as const;

const routeFor = (provider: Provider, plan: Plan, at: number): Route => {
  const i = (at - start) / minute;
  const used = Math.floor(((i % minutes) * plan.spend) / minutes);
  const full = route(
    at,
    [Math.floor(((i % 300) * (plan.burst ?? 0)) / 300), used],
    plan.account,
    "one"
  );
  const windows = plan.session ? full.windows : full.windows.slice(1);
  return {
    ...full,
    provider,
    windows:
      provider === "claude"
        ? windows
        : windows.map(({ claudeWindow: _name, ...w }) => w),
  };
};

const evidence = (
  provider: Provider,
  plans: readonly Plan[],
  template = plans[0]?.account ?? ""
): Evidence => {
  const cache: LayoutCache = new Map();
  return {
    now: end,
    history: Array.from({ length: 2 * minutes + 1 }, (_, i) => {
      const at = start + i * minute;
      return sample(
        at,
        plans.map((p) => routeFor(provider, p, at)),
        cache
      );
    }),
    roster: {
      since: start,
      intervals: [{ team: "team", from: start, to: null, enrolled: 1 }],
    },
    policy: {
      zone: "UTC",
      weekStartsOn: 1,
      annualLimit: null,
      failureRate: 0.05,
      otherMonthlyUsd: 0,
      reserve: 0.2,
      prices: [
        {
          provider,
          priceAsOf: end,
          monthlyUsdPerAccount: 25,
          fixedMonthlyUsd: 0,
          equivalentAccount: template,
        },
      ],
    },
    counters: Array.from({ length: (2 * week) / (15 * minute) }, (_, i) => ({
      bucket: start + i * 15 * minute,
      provider: "",
      requests: 0,
      failures: 0,
      blocked: 0,
      throttles: 0,
    })),
  };
};

const withTemplate = (source: Evidence, account: string): Evidence => ({
  ...source,
  policy: {
    ...source.policy,
    prices: source.policy.prices.map((p) => ({
      ...p,
      equivalentAccount: account,
    })),
  },
});

const read = (source: Evidence, teamSizes: readonly number[] = [1]) => {
  const { request, verify } = prepareCapacity(source, teamSizes, false);
  const { stages } = projectCapacity(request, verify);
  const [gauge] = gaugeView(prepareCapacity(source, [], true)).providers;
  assert.ok(gauge);
  return { stages: stages.map((s) => s.providers[0]), gauge };
};

const sized = ([now]: ReturnType<typeof read>["stages"]) => [
  now?.quality,
  now?.required,
];

test.each(providers)(
  "a %s plan without a five-hour limit sizes by its week",
  (provider) => {
    const { stages, gauge } = read(evidence(provider, [weekly]), [1, 2]);
    // 2520 per person against 8000 after the reserve.
    assert.deepEqual(
      stages.map((s) => [s?.quality, s?.required]),
      [
        ["ready", 1],
        ["ready", 1],
        ["ready", 2],
      ]
    );
    assert.ok("sparePercent" in gauge);
    assert.equal(gauge.window, "week");
    // Codex answers in whole percents, which can hide one more of the week.
    assert.equal(gauge.sparePercent, provider === "claude" ? 74 : 73);
  }
);

test.each(providers)(
  "a %s plan without a five-hour limit sizes beside one with both",
  (provider) => {
    const { stages, gauge } = read(evidence(provider, [both, weekly], "b"), []);
    // One plan with five hours is enough that Codex names no exact number.
    assert.deepEqual(
      sized(stages),
      provider === "claude" ? ["ready", 2] : ["review", null]
    );
    assert.ok("sparePercent" in gauge);
    assert.equal(gauge.subscriptions, 2);
    // Both weeks can hide one more percent, and one account may have to take both.
    assert.equal(gauge.sparePercent, provider === "claude" ? 74 : 72);
  }
);

test.each(providers)(
  "%s work measured without a five-hour limit never counts as free on one",
  (provider) => {
    // The weekly plan cannot carry its own work, although the other week is
    // nearly idle. Only a copy of the weekly plan can help.
    const source = evidence(provider, [
      { ...both, spend: 100, burst: 5 },
      { ...weekly, spend: 9000 },
    ]);
    const plan = (template: string) => {
      const { request, verify } = prepareCapacity(
        withTemplate(source, template),
        [],
        false
      );
      return projectCapacity(request, verify).stages.map((s) => s.providers[0]);
    };
    assert.deepEqual(
      sized(plan("b")),
      provider === "claude" ? ["ready", 3] : ["review", null]
    );
    assert.deepEqual(sized(plan("a")), ["review", null]);
  }
);

test.each([
  { name: "alone", others: [], fits: false },
  { name: "beside an idle week", others: [100], fits: true },
  // A ninth of 300 has to move. This week only has 10 to spare.
  { name: "beside a busy week", others: [7990], fits: false },
])("a burst over the five-hour reserve $name", ({ others, fits }) => {
  const plans = [
    { ...both, spend: 300, burst: 9000 },
    ...others.map((spend) => ({ ...weekly, spend })),
  ];
  const { request, verify } = prepareCapacity(
    evidence("claude", plans, "a"),
    [],
    false
  );
  const [now] = projectCapacity(request, verify).stages;
  const row = now?.providers[0];
  assert.equal(row?.quality === "ready" && row.additional === 0, fits);
});

// The five-hour limit alone is missed in both weeks. An idle week beside it
// can take that work, so the pool as a whole kept its reserve.
test.each(providers)(
  "%s bursts that an idle week can take raise no reserve alert",
  (provider) => {
    const busy = { ...both, spend: 300, burst: 9000 };
    const breach = (plans: readonly Plan[]) => {
      const { request, verify } = prepareCapacity(
        evidence(provider, plans, "a"),
        [],
        false
      );
      return growthBreach(request, provider, verify)?.breach;
    };
    assert.equal(breach([busy]), true);
    assert.equal(breach([busy, { ...weekly, spend: 100 }]), false);
  }
);

const holding = (
  provider: Provider,
  plan: Plan,
  at: number,
  remaining: number
) => {
  const row = routeFor(provider, plan, at);
  return { ...row, windows: row.windows.map((w) => ({ ...w, remaining })) };
};

// A week that continues across the other account's refill.
const continuing = (at: number, remaining: number) => {
  const row = holding("codex", { ...weekly, account: "c" }, at, remaining);
  const resetAt = start + week + 3 * hour;
  return { ...row, windows: row.windows.map((w) => ({ ...w, resetAt })) };
};

const openSplit = (other: Plan, at: number) =>
  boundaryUsage(
    sample(at - minute, [
      continuing(at - minute, 3000),
      holding("codex", other, at - minute, 10_000),
    ]),
    sample(at, [continuing(at, 1000), holding("codex", other, at, 10_000)]),
    "codex",
    at,
    false
  )?.unplaceable;

test("only a refilled week leaves the side of weekly work open", () => {
  assert.equal(openSplit(weekly, start + week), true);
  assert.equal(openSplit(both, start + 100 * hour), false);
});

const rows = (at: number, n: number, rate: number) =>
  sample(
    at,
    [both, weekly].map((plan) => {
      const full = route(at, [0, n * rate], plan.account, "one");
      const windows = plan.session ? full.windows : full.windows.slice(1);
      return { ...full, windows };
    })
  );

test("live speed compares the week when any account has no five-hour limit", () => {
  const last = start + 5 * week + 45 * minute;
  const history = [3, 2, 1].flatMap((weeks) =>
    Array.from({ length: 31 }, (_, n) =>
      rows(last - weeks * week + (n - 30) * minute, n, 20)
    )
  );
  const speed = (rate: number) =>
    gaugeSpeed(
      [
        ...history,
        ...Array.from({ length: 6 }, (_, n) =>
          rows(last + (n - 5) * minute, n, rate)
        ),
      ],
      {
        since: start,
        intervals: [{ team: "all", from: start, to: null, enrolled: 4 }],
      },
      "UTC"
    )?.("claude");
  assert.equal(speed(60), 3);
  assert.equal(speed(20), undefined);
});

const status = (
  provider: Provider,
  plans: readonly (Plan & { readonly left: number; readonly rate: number })[]
) => {
  const at = start + 2 * hour;
  const history = Array.from({ length: 61 }, (_, i) => {
    const time = at - (60 - i) * minute;
    return sample(
      time,
      plans.map((plan) => {
        const row = routeFor(provider, plan, time);
        return {
          ...row,
          windows: row.windows.map((w) => ({
            ...w,
            remaining: plan.left + (60 - i) * plan.rate,
          })),
        };
      })
    );
  });
  return forecast(provider, history, at);
};

test.each(providers)(
  "%s health runs out by the week and does not lend a missing five-hour limit",
  (provider) => {
    const rate = 2;
    const steady = status(provider, [{ ...weekly, left: 9000, rate }]);
    assert.equal(steady.state, "healthy");
    const low = status(provider, [{ ...weekly, left: 400, rate }]);
    assert.equal(low.state, "low");
    assert.equal(low.exhaustionAt, start + 2 * hour + 201 * minute);
    // The other account has room. What this work would take from its five
    // hours is unknown, so it cannot move the date.
    const mixed = status(provider, [
      { ...both, left: 9000, rate: 1 },
      { ...weekly, left: 400, rate },
    ]);
    assert.equal(mixed.state, "low");
    assert.equal(mixed.exhaustionAt, low.exhaustionAt);
    const fine = status(provider, [
      { ...both, left: 9000, rate: 1 },
      { ...weekly, left: 9000, rate },
    ]);
    assert.equal(fine.state, "healthy");
  }
);

// Each account has this much left after an hour at this rate per minute.
type Use = Plan & {
  readonly left: number;
  readonly rate: number;
  readonly model?: string;
  readonly paused?: boolean;
  /** Minutes until every limit of the account refills. */
  readonly refill?: number;
};
const after = (provider: Provider, uses: readonly Use[]) => {
  const at = start + 2 * hour;
  const history = Array.from({ length: 61 }, (_, i) => {
    const time = at - (60 - i) * minute;
    return sample(
      time,
      uses.map(({ left, rate, model = "one", paused, refill, ...plan }) => {
        const row = holding(provider, plan, time, left + (60 - i) * rate);
        return {
          ...row,
          model,
          healthy: paused !== true || i < 60,
          windows: row.windows.map((w) =>
            refill === undefined ? w : { ...w, resetAt: at + refill * minute }
          ),
        };
      })
    );
  });
  const { state, exhaustionAt } = forecast(provider, history, at);
  return [state, exhaustionAt === null ? null : (exhaustionAt - at) / minute];
};

const paused: Use = { ...weekly, left: 9000, rate: 1, paused: true };
const spent: Use = { ...weekly, left: 0, rate: 1 };

test.each(
  providers.flatMap((provider) =>
    [paused, spent].map((stopped) => ({ provider, stopped }))
  )
)(
  "$provider work without a place among the weekly-only accounts does not empty the pool",
  ({ provider, stopped }) => {
    const beside = (left: number, rate: number) =>
      after(provider, [{ ...both, left, rate }, stopped]);
    assert.deepEqual(beside(9000, 1), ["learning", null]);
    // An account that nobody used in the last hour can serve as well.
    assert.deepEqual(beside(9000, 0), ["learning", null]);
    // It still runs out at its own rate.
    assert.deepEqual(beside(10, 1), ["low", 11]);
    assert.equal(beside(0, 1)[0], "exhausted");
    assert.equal(beside(0, 0)[0], "exhausted");
  }
);

test.each(providers)(
  "%s work that finds a place again after a refill is followed from there",
  (provider) => {
    const idle = { ...both, left: 9000, rate: 1 };
    const dry = (rate: number) =>
      after(provider, [idle, { ...weekly, left: 0, rate, refill: 30 }]);
    // 10,000 at 50 a minute from the thirtieth minute on.
    assert.deepEqual(dry(50), ["low", 230]);
    // It lasts, but there is still no place for the work now.
    assert.deepEqual(dry(1), ["learning", null]);
  }
);

test.each(providers)(
  "%s accounts that all run out within a minute are exhausted",
  (provider) => {
    const uses: Use[] = [
      { ...both, left: 3, rate: 5 },
      { ...weekly, left: 3, rate: 4 },
    ];
    assert.equal(after(provider, uses)[0], "exhausted");
  }
);

test.each(providers)(
  "a %s model without any usable account is exhausted beside one that is served",
  (provider) => {
    const uses: Use[] = [
      { ...both, left: 9000, rate: 1 },
      paused,
      { ...paused, account: "c", model: "two" },
    ];
    assert.equal(after(provider, uses)[0], "exhausted");
    assert.equal(after(provider, uses.toReversed())[0], "exhausted");
  }
);

const level = (provider: Provider, left: number, short?: number) => {
  const quarter = 15 * minute;
  const at = start + 2 * 24 * hour;
  const [view] = pageStatus({
    now: at,
    incidents: [],
    history: [2, 1].map((n) => {
      const time = at - (n - 1) * quarter - 45_000;
      const plans = short === undefined ? [weekly] : [both, weekly];
      return sample(
        time,
        plans.map((plan) => {
          const row = routeFor(provider, plan, time);
          return {
            ...row,
            windows: row.windows.map((w) => ({
              ...w,
              remaining: w.periodMs === fiveHours ? (short ?? 0) : left,
            })),
          };
        })
      );
    }),
  }).providers;
  return view?.level;
};

test.each(providers)(
  "%s health levels follow the week that a plan reports",
  (provider) => {
    assert.equal(level(provider, 9000), "ok");
    assert.equal(level(provider, 0), "exhausted");
    // The second account has no five-hour limit to be empty.
    assert.equal(level(provider, 9000, 0), "ok");
    assert.equal(level(provider, 0, 9000), "exhausted");
  }
);
