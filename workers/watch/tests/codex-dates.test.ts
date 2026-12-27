// When the periods of a Codex pool begin, and how the provider dates them.
import assert from "node:assert/strict";

import { test } from "vitest";

import { withResets } from "../src/capture-format.ts";
import { limit, noReset, session, week } from "../src/claude-inventory.ts";
import { replayClaude } from "../src/claude-replay.ts";
import { measureUsage } from "../src/claude-usage.ts";
import { planReadings } from "../src/plan-readings.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { bookedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, sample, start } from "./claude-data.ts";
import {
  codex,
  dialOf,
  framesOf,
  moving,
  people,
  pool,
} from "./codex-pools.ts";
import { evidenceFor } from "./session-pools.ts";

// The minute in which the joined five hours of an account end.
const joinedEnd = (account: "a" | "b", i: number) => {
  const first = account === "a" ? 120 : 300;
  return i < first ? first : first + 300 * (1 + Math.floor((i - first) / 300));
};

// Two accounts with five hours that follow each other at fixed times, whatever
// anybody does. A clock that starts with use would find room that is not there.
test("joined periods need the third account that a clock by use would save", () => {
  const work = new Map([
    [360, 800],
    [450, 6000],
    [690, 6000],
  ]);
  const last = { a: 0, b: 0 };
  const spent = { a: 0, b: 0 };
  const weekly = { a: 0, b: 0 };
  const history = Array.from({ length: 800 }, (_, i) => {
    const at = start + i * minute;
    const routes = (["a", "b"] as const).map((account) => {
      const until = joinedEnd(account, i);
      if (until !== last[account]) {
        last[account] = until;
        spent[account] = 0;
      }
      const busy = i === 690 ? "b" : "a";
      const used = account === busy ? (work.get(i) ?? 0) : 0;
      spent[account] += used;
      weekly[account] += used / 8;
      return codex(
        at,
        account,
        [spent[account], weekly[account]],
        [start + until * minute, start + week]
      );
    });
    return sample(at, routes);
  });
  const usage = measureUsage(
    framesOf(history),
    [{ from: start, to: start + 799 * minute + 1 }],
    () => 1
  );
  assert.ok(!("reason" in usage));
  const fits = (accountCount: number, byUse: boolean) =>
    replayClaude(
      usage.steps,
      {
        accountCount,
        headcount: 2,
        peaks: [],
        provider: "codex",
        reserve: 0,
        sharedCapacity: false,
        weeklyDemand: 0,
      },
      0,
      () => byUse
    ) === null;
  assert.deepEqual(
    [fits(2, true), fits(2, false), fits(3, false)],
    [true, false, true]
  );
});

// Weeks of the two accounts end at fixed times, 0.4 of a week apart from each
// other. The second large request of the first account needs a third account.
// With a clock by use it would seem to fit.
const lumpy = (waits: "always" | "once" | "never") => {
  const step = 110_000;
  const spent = { a: [0, 0], b: [0, 0] };
  const ends = { a: [0, 0], b: [0, 0] };
  const requests = [
    [1.2, 640],
    [1.5, 4800],
    [2.3, 4800],
  ] as const;
  let last = start - step;
  return Array.from({ length: Math.ceil((3 * week) / step) + 5 }, (_, i) => {
    const at = start + i * step;
    const now = requests.find(
      ([when]) => start + when * week > last && start + when * week <= at
    );
    last = at;
    const routes = (["a", "b"] as const).map((account) => {
      const own = spent[account];
      const until = ends[account];
      const origin = start + (account === "a" ? 0.4 : 0) * week;
      const weekEnd = origin + week * (1 + Math.floor((at - origin) / week));
      own[1] = weekEnd === until[1] ? (own[1] ?? 0) : 0;
      until[1] = weekEnd;
      // Zero stands for five hours that wait for their first use.
      if (at >= (until[0] ?? 0)) {
        const first = start + 1.2 * week;
        const joins = waits === "never" || (waits === "once" && at >= first);
        until[0] = joins
          ? start + session * (1 + Math.floor((at - start) / session))
          : 0;
        own[0] = 0;
      }
      if (now) {
        until[0] = until[0] === 0 ? at + session : (until[0] ?? 0);
        own[0] = (own[0] ?? 0) + 1000;
        own[1] = (own[1] ?? 0) + now[1];
      }
      return codex(
        at,
        account,
        [own[0] ?? 0, own[1] ?? 0],
        [until[0] === 0 ? at + session : (until[0] ?? 0), weekEnd]
      );
    });
    return sample(at, routes);
  });
};

test.each(["always", "once", "never"] as const)(
  "weeks at fixed times get the account they need when five hours wait %s",
  (waits) => {
    const history = lumpy(waits);
    const evidence = evidenceFor(history, people, "codex", "a");
    const { request, verify } = prepareCapacity(evidence, [], false, true);
    const [stage] = projectCapacity(request, verify, "exhausted").stages;
    const [row] = stage?.providers ?? [];
    assert.equal(row?.required, 3, row?.reason ?? "");
  }
);

// Weeks that end inside a calendar week. A date a little later moves none of them
// into another one.
const joinedWeeks = {
  ...pool,
  ages: [26_000, 71_000],
  weekEnds: 30 * 60 * minute,
} as const satisfies BookedPool;

test.each([
  ["two seconds", () => 2000],
  ["ten seconds", () => 10_000],
  ["half a minute", () => 30_000],
  ["a minute", () => minute],
  [
    "up to the next minute",
    (end: number) => (minute - (end % minute)) % minute,
  ],
] as const)("periods dated %s late keep the figures", (_name, late) => {
  assert.equal(
    dialOf(bookedPool({ ...moving, late })),
    dialOf(bookedPool(moving))
  );
  assert.equal(
    dialOf(bookedPool({ ...joinedWeeks, late })),
    dialOf(bookedPool(joinedWeeks))
  );
});

test("a week that ends just after the calendar week counts its hidden percent there", () => {
  const recorded = { ...pool, ages: [26_000, 71_000] } as const;
  assert.equal(
    dialOf(bookedPool({ ...recorded, late: () => 2000 })),
    dialOf(bookedPool(recorded)) - 1
  );
});

// Every answer dates the same period a little differently, up to a minute apart.
const spread = (_end: number, answered: number) =>
  ((Math.floor(answered / 1000) * 37) % 59) * 1000;

test.each([
  ["start with use", moving],
  ["follow each other", joinedWeeks],
  ["start with use in many requests", { ...moving, busy: 3, real: 10 }],
] as const)(
  "dates up to a minute apart keep the figures of periods that %s",
  (_name, recorded) => {
    assert.equal(
      dialOf(bookedPool({ ...recorded, late: spread })),
      dialOf(bookedPool(recorded))
    );
  }
);

test("a limit just used keeps its date, however the next answer dates it", () => {
  const first = start + minute;
  const rows = [0, 1, 2, 3, 4].map((i) => {
    const at = start + i * minute + 1000;
    const answered = at - 1000;
    const used = i === 0 ? 0 : i * 100;
    const five = i === 0 ? answered : first + (i % 2) * 45_000;
    return sample(at, [
      {
        ...codex(answered, "a", [used, 500], [five + session, start + week]),
        observedAt: answered,
      },
    ]);
  });
  const dates = planReadings(rows).rows.map(
    (row) => row.routes[0]?.windows[0]?.resetAt
  );
  const real = first + 45_000 + session;
  assert.deepEqual(dates, [null, real, real, real, real]);
});

// One account uses this much of the five hours that end after 300 minutes, and
// as much of its week. What the plan counts for both.
const countedFor = (used: number, rounded: boolean, ends = 300) => {
  const history = Array.from({ length: ends + 60 }, (_, i) => {
    const at = start + i * minute;
    const open = i < ends;
    return sample(at, [
      codex(
        at,
        "a",
        [open && i > 10 ? used : 0, i > 10 ? used : 0],
        [start + (open ? ends : ends + 300) * minute, start + week]
      ),
    ]);
  });
  const usage = measureUsage(
    framesOf(history),
    [{ from: start, to: start + (ends + 59) * minute + 1 }],
    () => 1,
    false,
    undefined,
    rounded
  );
  assert.ok(!("reason" in usage));
  const [found] = usage.weeks;
  const five = found?.peaks.find(
    (peak) => peak.cycleEnd === start + ends * minute
  );
  return { five: five?.demand, week: found?.burn };
};

test("whole percents hide up to one more in each period in use", () => {
  const plain = countedFor(700, false);
  const more = countedFor(700, true);
  assert.equal((more.five ?? 0) - (plain.five ?? 0), 100);
  assert.equal((more.week ?? 0) - (plain.week ?? 0), 100);
  // A period without any use shown hides nothing that anybody could know of.
  assert.deepEqual(countedFor(0, true), countedFor(0, false));
  // No more than the limit has.
  assert.ok((countedFor(10_000, true).five ?? 0) <= limit);
});

test("a fraction in a stored balance takes nothing off that", () => {
  const plain = countedFor(750, false);
  const more = countedFor(750, true);
  assert.equal((more.five ?? 0) - (plain.five ?? 0), 100);
  assert.equal((more.week ?? 0) - (plain.week ?? 0), 100);
});

const burnOf = (provider: "claude" | "codex") => {
  const history = bookedPool({ ...pool, provider });
  const account = history[0]?.routes[0]?.account;
  const { request } = prepareCapacity(
    evidenceFor(history, people, provider, account),
    [],
    false
  );
  return request.providers[0]?.periods.map((period) => period.burn) ?? [];
};

test("Claude's percentages are counted as they are read", () => {
  const [claude, own] = [burnOf("claude"), burnOf("codex")];
  assert.equal(own.length, 2);
  // Two accounts, whose week ends once in each of these weeks.
  assert.ok(own.every((burn, i) => burn - (claude[i] ?? 0) >= 150));
});

test("an account that comes back unused proves no clock", () => {
  const history = lumpy("never");
  const step = 110_000;
  const last = history.at(-1);
  assert.ok(last);
  // The second account is away for 18 minutes and returns like a new one.
  const later = Array.from({ length: 35 }, (_, i) => {
    const at = last.at + (i + 1) * step;
    const other = last.routes[0]?.windows.map((w) => w.resetAt) ?? [];
    const own = codex(at, "a", [0, 0], [other[0] ?? 0, other[1] ?? 0]);
    const back = codex(at, "b", [0, 0], [at + session, at + week]);
    return sample(
      at,
      i < 10
        ? [
            own,
            {
              ...back,
              healthy: false,
              unavailable: true as const,
              windows: [],
            },
          ]
        : [own, back]
    );
  });
  assert.equal(planReadings([...history, ...later]).clocks?.length, 4);
});

test("dates of one period a few seconds apart keep the figures", () => {
  const history = bookedPool(moving);
  const apart = history.map((row, i) =>
    i % 7 === 0
      ? withResets(row, "codex", (_bucket, resetAt) => resetAt + 1000)
      : row
  );
  assert.equal(dialOf(apart), dialOf(history));
});

test("a Codex limit nobody has used is whole and has no date", () => {
  const [frame] = framesOf([
    sample(start, [codex(start, "a", [0, 100], [null, start + week])]),
  ]);
  assert.ok(frame);
  const [slot] = frame.slots;
  const five = slot?.counters.find((c) => c.name === "five_hour");
  assert.ok(five);
  assert.deepEqual(frame.values.slice(five.offset + 1, five.offset + 4), [
    limit,
    0,
    noReset,
  ]);
  assert.equal(five.period, session);
});
