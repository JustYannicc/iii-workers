import assert from "node:assert/strict";

import { test } from "vitest";

import { alerts, pausedRecoveries } from "../src/alarms.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { Reading, WindowReading } from "../src/readings.ts";
import {
  day,
  minute,
  provider,
  start,
  training,
  week,
} from "./planning-data.ts";

const quarter = 15 * minute;
const hour = 60 * minute;
const session = 5 * hour;

interface Use {
  readonly at: number;
  readonly amount: number;
}
interface Pool {
  readonly uses: readonly Use[];
  readonly people?: readonly number[];
  readonly refill?: number;
  readonly short?: boolean;
}

// Both balances fall by the same work. Each refills on its own schedule.
const reading = (
  at: number,
  uses: readonly Use[],
  refill: number,
  short: boolean
): Reading => {
  const window = (
    bucket: string,
    periodMs: number,
    limit: number,
    origin: number
  ): WindowReading => {
    const opened = at - ((at - origin + 4 * week) % periodMs);
    const used = uses
      .filter((use) => use.at >= opened && use.at <= at)
      .reduce((total, use) => total + use.amount, 0);
    return {
      bucket,
      cadence: "fixed",
      kind: "quota",
      limit,
      observedAt: at,
      periodMs,
      remaining: limit - used,
      reserved: 0,
      resetAt: opened + periodMs,
      shared: false,
      unit: "tokens",
    };
  };
  return {
    at,
    regular: true,
    routes: [
      {
        account: "slot",
        billing: "quota",
        connected: true,
        healthy: true,
        maxStreams: 2,
        model: "base",
        observedAt: at,
        provider,
        streams: 0,
        windows: [
          window("weekly", week, 100, refill),
          ...(short ? [window("short", session, 50, start)] : []),
        ],
      },
    ],
  };
};

const end = start + 4 * week;
const pool = ({
  uses,
  people = [4, 4, 4, 4],
  refill = start,
  short = true,
}: Pool): Evidence => ({
  counters: Array.from({ length: (end - start) / quarter }, (_, i) => ({
    blocked: 0,
    bucket: start + i * quarter,
    failures: 0,
    provider: "",
    requests: 0,
    throttles: 0,
  })),
  history: Array.from({ length: (end - start) / minute + 1 }, (_, i) =>
    reading(start + i * minute, uses, refill, short)
  ),
  now: end,
  policy: {
    ...training.policy,
    prices: training.policy.prices.map((price) => ({
      ...price,
      priceAsOf: end - minute,
    })),
  },
  roster: {
    intervals: people.map((enrolled, i) => ({
      enrolled,
      from: start + i * week,
      team: "team",
      to: i === people.length - 1 ? null : start + (i + 1) * week,
    })),
    since: start,
  },
});

const spend = (at: number, total: number, parts = total / 5): readonly Use[] =>
  Array.from({ length: parts }, (_, i) => ({
    amount: total / parts,
    at: at + i * minute,
  }));
// Each week's use on its second day, in two sessions unless told otherwise.
const weekly = (burns: readonly number[], together: readonly number[] = []) =>
  burns.flatMap((burn, i) => {
    const at = start + i * week + day + hour;
    return together.includes(i)
      ? spend(at, burn)
      : [...spend(at, burn / 2, 5), ...spend(at + session, burn / 2, 5)];
  });

const without = (input: Evidence, from: number, minutes: number): Evidence => ({
  ...input,
  history: input.history.filter(
    (row) => row.at <= from || row.at >= from + minutes * minute
  ),
});
// A restart loses the record of the quarter hour it happened in.
const restarted = (input: Evidence, index: number): Evidence => {
  const at = start + index * week + 2 * day;
  return {
    ...without(input, at, 4),
    counters: input.counters.filter((row) => row.bucket !== at),
  };
};
const refused = (input: Evidence): Evidence => ({
  ...input,
  counters: input.counters.map((row, i) =>
    i === 0 ? { ...row, blocked: 1, failures: 1, provider } : row
  ),
});
const editRoutes = (
  input: Evidence,
  edit: (
    route: Reading["routes"][number],
    at: number
  ) => readonly Reading["routes"][number][]
): Evidence => ({
  ...input,
  history: input.history.map((row) => ({
    ...row,
    routes: row.routes.flatMap((route) => edit(route, row.at)),
  })),
});

const answer = (input: Evidence, teamSizes: readonly number[] = []) => {
  const page = prepareCapacity(input, teamSizes, false, true);
  const { stages } = projectCapacity(page.request, page.verify, "exhausted");
  const monitor = prepareCapacity(input, [], false);
  const projection = projectCapacity(monitor.request, monitor.verify);
  const breach = growthBreach(monitor.request, provider, monitor.verify);
  const signals = {
    annualLimit: null,
    breaches: new Set(breach?.breach === true ? [provider] : []),
    failures: null,
    missing: false,
    projection,
    status: {
      asOf: input.now,
      incidents: [],
      providers: [
        {
          deficit: 0,
          exhaustionAt: null,
          healthy: 1,
          nextResetAt: null,
          paid: 1,
          provider,
          state: "healthy" as const,
          unit: "tokens",
        },
      ],
    },
  };
  const [dial] = gaugeView(prepareCapacity(input, [], true)).providers;
  assert.ok(dial);
  const warning = alerts(signals).find((signal) => signal.kind === "reserve");
  return {
    dial,
    paused: pausedRecoveries(signals).get(provider)?.has("reserve"),
    plans: stages.map((stage) => stage.providers[0]),
    warning: warning?.details,
    warns: warning !== undefined,
  };
};
type Answer = ReturnType<typeof answer>;

const exact = ({ plans: [plan], dial, warns }: Answer) => {
  assert.equal(plan?.quality, "ready");
  assert.ok("sparePercent" in dial);
  assert.equal(dial.upperBound, undefined);
  return {
    more: dial.additional,
    required: plan.required,
    spare: dial.sparePercent,
    warns,
  };
};
// A minimum never looks like a count, carries no cost and closes no warning.
const bound = ({ plans: [plan], dial, paused, warns }: Answer) => {
  assert.equal(plan?.quality, "review");
  assert.equal(plan.required, null);
  assert.equal(plan.monthlyUsd, null);
  assert.equal(plan.demand, null);
  assert.equal(paused, true);
  assert.ok("sparePercent" in dial);
  assert.equal(dial.upperBound, true);
  return {
    more: dial.additional,
    required: plan.minimumAccounts,
    spare: dial.sparePercent,
    warns,
  };
};
const learning = ({ plans, dial, paused, warns }: Answer) => {
  for (const plan of plans) {
    assert.equal(plan?.quality, "learning");
    assert.equal(plan.required, null);
    assert.equal(plan.minimumAccounts, undefined);
  }
  assert.ok(!("sparePercent" in dial));
  assert.equal(paused, true);
  assert.equal(warns, false);
};

const steady = pool({ uses: weekly([40, 40, 40, 40]) });

test("a restart in any one of four weeks gives a minimum at once", () => {
  assert.deepEqual(exact(answer(steady)), {
    more: 0,
    required: 1,
    spare: 60,
    warns: false,
  });
  for (const index of [0, 1, 2, 3]) {
    assert.deepEqual(bound(answer(restarted(steady, index))), {
      more: 0,
      required: 1,
      spare: 60,
      warns: false,
    });
  }
});

test("a minimum grows with the team and never exceeds the full history", () => {
  const input = pool({ uses: weekly([50, 60, 70, 70]) });
  const counts = answer(input, [8]).plans.map((plan) => plan?.required);
  const minima = answer(restarted(input, 1), [8]).plans.map(
    (plan) => plan?.minimumAccounts
  );
  assert.deepEqual(counts, [1, 3]);
  assert.deepEqual(minima, [1, 3]);
});

test("missing growth lowers the answer only as a marked bound", () => {
  const input = pool({ uses: weekly([50, 60, 70, 80]) });
  const full = exact(answer(input));
  assert.equal(full.required, 2);
  assert.equal(full.warns, true);
  const stopped = bound(answer(restarted(input, 1)));
  assert.equal(stopped.required, 1);
  assert.equal(stopped.warns, false);
  assert.ok(stopped.spare >= full.spare);
});

test("busy weeks before a stop count for the minimum and send no warning", () => {
  const input = pool({ uses: weekly([90, 90, 40, 40]) });
  const full = exact(answer(input));
  assert.deepEqual(full, { more: 1, required: 2, spare: 10, warns: false });
  const stopped = bound(answer(restarted(input, 2)));
  assert.deepEqual(stopped, full);
  assert.deepEqual(bound(answer(restarted(input, 1))), {
    more: 0,
    required: 1,
    spare: 60,
    warns: false,
  });
});

test("only a run through the last calendar week can send a warning", () => {
  const input = pool({ uses: weekly([40, 90, 90, 90]) });
  assert.equal(exact(answer(input)).warns, true);
  assert.equal(bound(answer(restarted(input, 0))).warns, true);
  const late = bound(answer(restarted(input, 3)));
  assert.equal(late.required, 2);
  assert.equal(late.warns, false);
});

test("a warning names the limit that runs short", () => {
  // Forty-five of 100 a week, but of 50 in one session.
  const together = pool({ uses: weekly([40, 40, 45, 45], [2, 3]) });
  assert.equal(
    answer(restarted(together, 1)).warning,
    "Demand within one limit period exceeds that limit at the configured reserve."
  );
  const busy = pool({ uses: weekly([40, 90, 90, 90]) });
  assert.equal(
    answer(restarted(busy, 0)).warning,
    "Weekly demand exceeds capacity at the configured reserve."
  );
});

test("a failed first reading this week sends no new warning", () => {
  const uses = weekly([40, 90, 90, 90]);
  const input = restarted(pool({ uses }), 0);
  assert.equal(bound(answer(input)).warns, true);
  const later: Evidence = {
    ...input,
    history: [
      ...input.history.slice(0, -1),
      { at: end, regular: true, routes: [], unavailable: true },
      reading(end + minute, uses, start, true),
    ],
    now: end + minute,
  };
  const stopped = bound(answer(later));
  assert.equal(stopped.required, 2);
  assert.equal(stopped.warns, false);
});

test("a missed minute between two complete weeks leaves two runs", () => {
  const input = pool({ uses: weekly([90, 90, 40, 40]) });
  const at = start + 2 * week;
  const stopped = bound(answer(without(input, at - minute, 2)));
  assert.deepEqual(stopped, { more: 1, required: 2, spare: 10, warns: false });
});

test("a run forgets the balance a larger team left behind", () => {
  // The weekly limit refills on Thursday. Twelve people used 75 before the
  // third week began and four people used 20 after it.
  const input = pool({
    people: [12, 12, 4, 4],
    refill: start + 3 * day,
    short: false,
    uses: [
      ...spend(start + week + 5 * day, 75),
      ...spend(start + 2 * week + day, 20),
      ...spend(start + 2 * week + 5 * day, 30),
      ...spend(start + 3 * week + 5 * day, 10),
    ],
  });
  assert.equal(exact(answer(input)).required, 1);
  const stopped = bound(answer(restarted(input, 1)));
  assert.equal(stopped.required, 1);
  assert.equal(stopped.warns, false);
});

test("a dial below reserve stays there after a restart", () => {
  // The last two weeks each fit in one session, close to its limit.
  const input = pool({ uses: weekly([50, 40, 45, 45], [2, 3]) });
  const full = exact(answer(input));
  assert.deepEqual([full.spare, full.more], [10, 1]);
  const stopped = bound(answer(restarted(input, 1)));
  assert.deepEqual([stopped.spare, stopped.more], [10, 1]);
});

test("a dropped week with a busier session leaves an upper bound", () => {
  const input = pool({ uses: weekly([40, 40, 40, 40], [0]) });
  assert.equal(exact(answer(input)).spare, 20);
  assert.equal(bound(answer(restarted(input, 1))).spare, 60);
});

test("one or two people get no bound on the page or the dial", () => {
  const input = pool({ people: [2, 2, 2, 2], uses: weekly([90, 90, 40, 40]) });
  assert.equal(exact(answer(input)).required, 2);
  learning(answer(restarted(input, 1)));
  const dip = pool({ people: [4, 4, 2, 4], uses: weekly([40, 40, 40, 40]) });
  learning(answer(restarted(dip, 1)));
});

test("a stop with use in it is never replayed as one load", () => {
  const at = start + week + 3 * day;
  const input = pool({
    uses: [...weekly([40, 40, 40, 40]), ...spend(at + minute, 30)],
  });
  const counts = answer(input, [12]).plans.map((plan) => plan?.required);
  const stopped = answer(without(input, at, 8), [12]);
  bound(stopped);
  for (const [i, plan] of stopped.plans.entries()) {
    const count = counts[i];
    assert.ok(count !== null && count !== undefined);
    assert.ok((plan?.minimumAccounts ?? Infinity) <= count);
  }
});

test("a failed capture before the oldest week changes nothing", () => {
  const input = pool({
    refill: start + 3 * day,
    uses: weekly([40, 40, 40, 40]),
  });
  const before = reading(start - minute, [], start + 3 * day, true);
  const failed = {
    at: before.at,
    regular: true,
    routes: [],
    unavailable: true,
  };
  const older: Evidence = {
    ...input,
    history: [failed, ...input.history],
    roster: {
      intervals: input.roster.intervals.map((row, i) =>
        i === 0 ? { ...row, from: start - day } : row
      ),
      since: start - day,
    },
  };
  assert.deepEqual(answer(older).plans, answer(input).plans);
});

test("a refused request beside a stop keeps the bound", () => {
  const input = refused(steady);
  assert.equal(answer(input).plans[0]?.minimumAccounts, 1);
  assert.equal(bound(answer(restarted(input, 2))).required, 1);
  assert.equal(bound(answer(restarted(input, 1))).required, 1);
});

test("a missing price hides costs and leaves the minimum", () => {
  const input = restarted(steady, 1);
  const unpriced: Evidence = {
    ...input,
    policy: {
      ...input.policy,
      prices: input.policy.prices.map((price) => ({
        ...price,
        monthlyUsdPerAccount: null,
      })),
    },
  };
  assert.deepEqual(bound(answer(unpriced)), bound(answer(input)));
});

test("two incomplete weeks and a stop across a week boundary never guess", () => {
  learning(answer(restarted(restarted(steady, 1), 2)));
  // The next reading need not fall on the boundary itself.
  for (const index of [1, 2, 3]) {
    const at = start + index * week - 2 * minute;
    const { plans, dial, warns } = answer(without(steady, at, 3));
    assert.equal(plans[0]?.required, null);
    assert.ok((plans[0].minimumAccounts ?? 1) <= 1);
    assert.ok(!("sparePercent" in dial) || dial.upperBound === true);
    assert.equal(warns, false);
  }
});

test("a moved reset date never counts the same use twice", () => {
  // At the second refill the provider moves the date by a day, unrefilled.
  const used = pool({ short: false, uses: spend(start + day, 60) });
  const input = editRoutes(used, (route, at) => [
    {
      ...route,
      windows: route.windows.map((w) => {
        const moved = at >= start + week && at < start + week + day;
        return moved
          ? { ...w, remaining: 40, resetAt: start + week + day }
          : {
              ...w,
              resetAt:
                at < start + week
                  ? w.resetAt
                  : at -
                    start -
                    day -
                    ((at - start - day) % week) +
                    start +
                    day +
                    week,
            };
      }),
    },
  ]);
  for (const evidence of [input, restarted(input, 2), restarted(input, 3)]) {
    const { plans, warns, dial } = answer(evidence);
    assert.equal(plans[0]?.required, null);
    assert.ok((plans[0].minimumAccounts ?? 1) <= 1);
    assert.ok(!("sparePercent" in dial) || dial.upperBound === true);
    assert.equal(warns, false);
  }
});

test("models that split a shared counter are not added up", () => {
  const split = start + 2 * week;
  const input = editRoutes(
    pool({ short: false, uses: weekly([40, 40, 60, 60]) }),
    (route, at) =>
      ["base", "other"].map((model) => ({
        ...route,
        model,
        windows: route.windows.map((w) => ({
          ...w,
          bucket: at < split ? "common" : model,
        })),
      }))
  );
  for (const evidence of [input, restarted(input, 1)]) {
    const { plans, warns, dial } = answer(evidence);
    assert.equal(plans[0]?.required, null);
    assert.ok((plans[0].minimumAccounts ?? 1) <= 1);
    assert.ok(!("sparePercent" in dial) || dial.sparePercent >= 40);
    assert.equal(warns, false);
  }
});

const third = start + 2 * week;
test("use from outside the pool never enters the bound", () => {
  // A second account joins, leaves and returns with 90 used elsewhere.
  const input = editRoutes(steady, (route, now) => [
    route,
    ...((now >= third + day && now < third + 2 * day) || now >= third + 5 * day
      ? [
          {
            ...route,
            account: "added",
            windows: route.windows.map((w) => ({
              ...w,
              bucket: `${w.bucket}-added`,
              remaining:
                w.bucket === "weekly" &&
                now >= third + 5 * day &&
                now < third + week
                  ? 10
                  : (w.limit ?? 0),
            })),
          },
        ]
      : []),
  ]);
  for (const evidence of [input, restarted(input, 0), restarted(input, 1)]) {
    const { plans, dial, warns } = answer(evidence);
    assert.ok((plans[0]?.minimumAccounts ?? 1) <= 1);
    assert.ok(!("sparePercent" in dial) || dial.sparePercent >= 60);
    assert.equal(warns, false);
  }
});

test("a pool without a missing week keeps its own reason", () => {
  // An account joins during the second week. Nothing stopped or was refused.
  const input = editRoutes(steady, (route, at) => [
    route,
    ...(at >= start + week + 2 * day
      ? [
          {
            ...route,
            account: "added",
            windows: route.windows.map((w) => ({
              ...w,
              bucket: `${w.bucket}-added`,
              remaining: w.limit ?? 0,
            })),
          },
        ]
      : []),
  ]);
  const [plan] = answer(input).plans;
  assert.equal(plan?.quality, "learning");
  assert.equal(plan.reason, "A required quota limit is unknown");
});
