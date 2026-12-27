import assert from "node:assert/strict";

import { test } from "vitest";

import {
  inventory,
  noReset,
  refusal,
  session,
} from "../src/claude-inventory.ts";
import { replayClaude } from "../src/claude-replay.ts";
import { closingDebit } from "../src/claude-usage.ts";
import { minute, minutes, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";

const trial = (accountCount: number, reserve: number) => ({
  accountCount,
  headcount: 1,
  provider: "claude",
  sharedCapacity: false,
  weeklyDemand: 0,
  peaks: [],
  reserve,
});

const expiryReadings = (count: number) =>
  minutes(count, (at, index) => {
    const row = route(at, [index >= 300 ? 100 : 0, 0]);
    return [
      {
        ...row,
        windows: row.windows.map((window, counter) => {
          let { resetAt } = window;
          if (counter === 0) {
            if (index === 300) {
              resetAt = null;
            } else if (index > 300) {
              resetAt = start + 2 * session;
            } else {
              resetAt = start + session;
            }
          }
          return { ...window, resetAt };
        }),
      },
    ];
  });

test("a sessionless Claude inventory keeps its weekly counter and refuses a missing week", () => {
  const full = route(start, [0, 0]);
  const weeklyOnly = {
    ...full,
    windows: full.windows.filter(
      (window) => window.claudeWindow !== "five_hour"
    ),
  };
  const reading = sample(start, [weeklyOnly]);
  const check = inventory(reading);
  assert.ok(!("reason" in check));
  assert.ok(!("reason" in check(reading, 1)));

  const sessionOnly = sample(start, [route(start, [0])]);
  assert.equal(inventory(sessionOnly), refusal.unknown);
});

test("each copy of a burst sees the rate after the previous debit", () => {
  const result = minutes(2, (at, index) => [
    route(at, [0, index * 3500], "a"),
    route(at, [0, index * 5500], "b"),
  ]);
  assert.ok(!("reason" in result));
  const doubled = { ...trial(2, 0), headcount: 2 };
  assert.equal(replayClaude(result.steps, doubled, 0), null);
  assert.equal(
    replayClaude(result.steps, { ...doubled, reserve: 0.11 }, 0)?.at,
    start + minute
  );
});

test("a lower rate wins when a session hold blocks the faster account", () => {
  const held = {
    a: [9000, 0],
    b: [8000, 5000],
  };
  const result = minutes(2, (at, index) =>
    Object.entries(held).map(([account, reservations]) => {
      const row = route(at, [account === "b" ? index * 2000 : 0, 0], account);
      return {
        ...row,
        windows: row.windows.map((window, position) => ({
          ...window,
          reserved: reservations[position] ?? 0,
        })),
      };
    })
  );
  assert.ok(!("reason" in result));
  assert.equal(replayClaude(result.steps, trial(2, 0), 0), null);
  assert.equal(
    replayClaude(result.steps, trial(2, 0.01), 0)?.at,
    start + minute
  );
});

test.each([
  [45, 9, 10],
  [45, 10, 5],
  [70, 9, 10],
  [70, 10, undefined],
] as const)(
  "a %i point middle burst with %i accounts keeps selector order",
  (middle, n, expected) => {
    const accounts = ["a", "c", "d", "e", "f", "g", "h", "i", "j", "b"].slice(
      0,
      n
    );
    const result = minutes(4, (at, i) =>
      accounts.map((account) => {
        const change =
          { a: [10, 50, 50, 90], c: [20, 20, 20 + middle, 20 + middle] }[
            account
          ]?.[i] ?? 0;
        return {
          ...route(
            at,
            [0, change * 100, 0, 0, 0, 0],
            account,
            "opus",
            start - minute
          ),
          streams:
            account === "a" || (i < 3 && ["b", "c"].includes(account)) ? 0 : 1,
        };
      })
    );
    assert.ok(!("reason" in result));
    const best = Array.from({ length: 101 }, (_, i) => 100 - i).find(
      (p) => !replayClaude(result.steps, trial(n, p / 100), 0)
    );
    assert.equal(best, expected);
  }
);

test.each([
  [2000, 7800, 100, 100, 22],
  [8200, 100, 500, 0, 18],
  [100, 100, 8700, 0, 13],
  [500, 0, 100, 9200, 8],
] as const)(
  "the tightest of week %i, family %i, app %i and product %i sets reserve",
  (all, family, oauth, cowork, spare) => {
    const result = minutes(3, (at, i) =>
      ["opus", "sonnet"].map((m) =>
        route(
          at,
          i ? [200, all, family, 50, oauth, cowork] : [0, 0, 0, 0, 0, 0],
          "a",
          m
        )
      )
    );
    assert.ok(!("reason" in result));
    assert.equal(result.weeks[0]?.burn, all);
    assert.equal(result.weeks[0]?.peaks.length, 6);
    assert.equal(replayClaude(result.steps, trial(1, spare / 100), 0), null);
    assert.ok(replayClaude(result.steps, trial(1, (spare + 1) / 100), 0));
  }
);

test("a plan with no family counter only enforces its own measured limits", () => {
  const result = minutes(2, (at, i) => [route(at, [100 * i, 2000 * i])]);
  assert.ok(!("reason" in result));
  assert.equal(result.weeks[0]?.peaks.length, 2);
  assert.equal(replayClaude(result.steps, trial(1, 0.8), 0), null);
  assert.ok(replayClaude(result.steps, trial(1, 0.81), 0));
});

const check = (...routes: Route[]) => inventory(sample(start, routes));

test("duplicate counters, missing terms and non-equivalent models stay unknown", () => {
  const full = route(start, [0, 0, 0, 0, 0, 0]);
  const other = route(start, [0, 0, 0, 0, 0, 0], "a", "sonnet");
  const [first] = full.windows;
  assert.ok(first);

  assert.equal(
    check({ ...full, windows: [...full.windows, first] }),
    refusal.duplicate
  );
  assert.equal(
    check({
      ...full,
      windows: [...full.windows, { ...first, bucket: "other" }],
    }),
    refusal.duplicate
  );
  assert.equal(
    check({
      ...full,
      windows: full.windows.map((w) => ({ ...w, limit: null })),
    }),
    refusal.unknown
  );
  assert.equal(check(route(start, [0])), refusal.unknown);
  assert.equal(
    check(full, { ...other, windows: other.windows.slice(0, 2) }),
    refusal.model
  );
  assert.equal(
    check(full, other, route(start, [0, 0, 0, 0, 0, 0], "b")),
    refusal.model
  );
  assert.equal(check(full, { ...full, account: "b" }), refusal.duplicate);
});

test("only a short uncovered interval at a verified reset can be estimated", () => {
  assert.equal(closingDebit(299, 300 * minute, minute), 1);
  // The last answer of a week is up to a minute and a half old at its close.
  assert.equal(closingDebit(299, 300 * minute, 86_000), 2);
  // A missing capture and a late date can add up to two minutes and more.
  assert.equal(closingDebit(299, 300 * minute, 2 * minute), 3);
  // The plan carries a balance on for less than four minutes, and the next
  // capture follows in less than two.
  assert.equal(closingDebit(299, 300 * minute, 4 * minute), 5);
  assert.equal(closingDebit(299, 300 * minute, 6 * minute), undefined);
  assert.equal(closingDebit(299, minute, minute), undefined);
  const result = minutes(2, (at, i) => {
    const r = route(at, [0, 0]);
    return [
      {
        ...r,
        windows: r.windows.map((w) => ({
          ...w,
          resetAt: (w.resetAt ?? 0) - i * 6000,
        })),
      },
    ];
  });
  assert.equal(result, refusal.reset);
});

test("idle counters without a reset stay usable without creating a forecast cycle", () => {
  const result = minutes(3, (at) => {
    const row = route(at, [0, 0]);
    return [
      {
        ...row,
        windows: row.windows.map((window) => ({ ...window, resetAt: null })),
      },
    ];
  });
  assert.ok(!("reason" in result));
  assert.deepEqual(result.weeks[0], { burn: 0, peaks: [] });
  assert.ok(
    result.steps.every((step) => step.debit.every((debit) => debit === 0))
  );
  assert.equal(replayClaude(result.steps, trial(1, 0), 0), null);
  assert.equal(noReset, -1);
});

test("a real reset appearing after an idle no-reset reading does not open a new quota cycle", () => {
  const result = minutes(3, (at, index) => {
    const row = route(at, [0, index === 2 ? 200 : 0], "a", "opus", start);
    return [
      {
        ...row,
        windows: row.windows.map((window) => ({
          ...window,
          resetAt: index < 2 ? null : window.resetAt,
        })),
      },
    ];
  });
  assert.ok(!("reason" in result));
  assert.deepEqual(
    result.steps.map((step) => [...step.debit]),
    [
      [0, 0],
      [0, 0],
      [0, 200],
    ]
  );
  assert.equal(result.weeks[0]?.burn, 200);
  assert.equal(result.weeks[0]?.peaks.length, 2);
  assert.deepEqual(
    result.weeks[0]?.peaks.map((peak) => peak.demand).toSorted((a, b) => a - b),
    [0, 200]
  );
  assert.equal(replayClaude(result.steps, trial(1, 0), 0), null);
});

test.each([0, -minute])(
  "the first clock dates opening usage relative to training (cycle offset %i)",
  (offset) => {
    const result = minutes(3, (at, i) => {
      const row = route(at, [0, 200 + i], "a", "opus", start + offset);
      return [
        {
          ...row,
          windows: row.windows.map((w) => ({
            ...w,
            resetAt: i === 2 ? w.resetAt : null,
          })),
        },
      ];
    });
    assert.ok(!("reason" in result));
    const opening = offset === 0 ? 200 : 0;
    assert.deepEqual(
      result.steps.map((step) => step.debit[1]),
      [opening, 1, 1]
    );
    assert.equal(result.weeks[0]?.burn, opening + 2);
    assert.equal(replayClaude(result.steps, trial(1, 0), 0), null);
  }
);

test("a dated expiry can justify one no-reset observation when the next reading confirms its cycle", () => {
  assert.equal(expiryReadings(301), refusal.reset);
  const result = expiryReadings(302);
  assert.ok(!("reason" in result));
  assert.deepEqual(result.steps.at(-2)?.debit, new Uint16Array([100, 0]));
  const [week] = result.weeks;
  assert.ok(week);
  assert.ok(
    week.peaks.some((peak) => peak.weekly !== true && peak.demand === 100)
  );
  assert.equal(replayClaude(result.steps, trial(1, 0), 0), null);
});

test("a balance increase with no reported reset remains unexplained", () => {
  const result = minutes(2, (at, index) => {
    const row = route(at, [index === 0 ? 1000 : 0, 0]);
    return [
      {
        ...row,
        windows: row.windows.map((window) => ({ ...window, resetAt: null })),
      },
    ];
  });
  assert.equal(result, refusal.reset);
});

// Account b fills most of each session. Account a stands for new accounts.
// Two of each piece of work need two accounts with a session at that time.
const threeSessions = (used: (index: number) => number, dated: boolean) =>
  minutes(870, (at, index) => {
    const own = index % 300 >= 30 ? 9000 : 0;
    const past = 9000 * Math.floor(index / 300);
    const idle = route(at, [0, used(index)], "a");
    return [
      {
        ...idle,
        windows: idle.windows.map((window) => ({
          ...window,
          resetAt: dated ? window.resetAt : null,
        })),
      },
      route(at, [own, Math.floor((past + own) / 100)], "b"),
    ];
  });

test.each([
  ["has dates", true],
  ["was never used", false],
])(
  "new accounts refill by their own use, whether the one they copy %s",
  (_name, dated) => {
    const result = threeSessions(() => 0, dated);
    assert.ok(!("reason" in result));
    // The third session needs an account that worked in the first.
    const request = { ...trial(3, 0), headcount: 2 };
    assert.equal(replayClaude(result.steps, request, 0), null);
    assert.equal(
      replayClaude(result.steps, { ...request, headcount: 4 }, 0)?.at,
      start + 30 * minute
    );
  }
);

test.each([
  ["with a session", true],
  ["unused", false],
])(
  "a limit refills a period after its first use, not when the real one did: opened %s",
  (_name, dated) => {
    // The work comes at minute 590, just before the real session ends, and again
    // at minute 620.
    const result = minutes(630, (at, index) => {
      const used = (index >= 590 && index < 600) || index >= 620 ? 6000 : 0;
      const own = route(at, [used, 0], "a");
      const windows = own.windows.map((w, i) =>
        i === 0 && index < 590 && !dated ? { ...w, resetAt: null } : w
      );
      return [{ ...own, windows }, route(at, [0, 0], "b")];
    });
    assert.ok(!("reason" in result));
    const twice = (accountCount: number) =>
      replayClaude(
        result.steps,
        { ...trial(accountCount, 0), headcount: 2 },
        1
      );
    assert.equal(twice(3)?.at, start + 620 * minute);
    assert.equal(twice(4), null);
  }
);

test("only the use that a limit may have taken at its end is an estimate", () => {
  const result = minutes(302, (at, index) => [route(at, [index % 300, 0])]);
  assert.ok(!("reason" in result));
  assert.deepEqual(
    result.steps.flatMap((step) => (step.estimated === true ? [step.at] : [])),
    [start + 300 * minute - 1]
  );
});

test("a refilled limit holds the reserve back again", () => {
  const result = minutes(320, (at, index) => {
    const second = index >= 310 ? 9000 : 0;
    return [route(at, [index >= 305 && index < 310 ? 5000 : second, 0])];
  });
  assert.ok(!("reason" in result));
  assert.equal(replayClaude(result.steps, trial(1, 0.1), 0), null);
  assert.equal(
    replayClaude(result.steps, trial(1, 0.2), 0)?.at,
    start + 310 * minute
  );
});

test("an estimated use costs units but does not start a session", () => {
  const result = minutes(310, (at, index) => {
    let used = 0;
    if (index >= 200) {
      used = index >= 305 ? 9000 : 4500;
    }
    const row = route(at, [used, 0]);
    const resetAt = index < 200 ? null : start + 200 * minute + session;
    return [
      {
        ...row,
        windows: row.windows.map((w, i) => (i === 0 ? { ...w, resetAt } : w)),
      },
    ];
  });
  assert.ok(!("reason" in result));
  const { 4: early } = result.steps;
  assert.ok(early);
  // Five hours after the estimate, the session that really began in minute 200
  // still runs.
  const estimate = {
    ...early,
    debit: new Uint16Array([9, 0]),
    estimated: true,
  };
  const steps = result.steps.toSpliced(5, 0, estimate);
  assert.equal(replayClaude(steps, trial(1, 0.2), 0)?.at, start + 305 * minute);
});

// One account and what it uses of its week on some days, with the week end that
// each reading shows, if any.
type Day = readonly [on: number, used: number, ends?: number];
const day = 1440 * minute;
const onDays = (days: readonly Day[], limits: readonly number[] = [0, 0]) => {
  const readings = minutes(days.length, (at) => [route(at, limits, "a")]);
  assert.ok(!("reason" in readings));
  return readings.steps.map((step, i) => {
    const [on, used, ends] = days[i] ?? [0, 0];
    const at = start + on * day;
    const { counters = [] } = step.frame.slots[0] ?? {};
    const values = [...step.frame.values];
    for (const { name, offset } of counters) {
      const known = name === "seven_day" && ends !== undefined;
      values[offset + 3] = known ? start + ends * day : noReset;
    }
    // The work counts towards the last limit.
    const debit = new Uint16Array([...limits.slice(1).fill(0), used]);
    return { ...step, at, debit, frame: { ...step.frame, at, values } };
  });
};

// The week ends on day 2 and on day 9. Nobody uses it before day 8.
const lateUse = (last: number) =>
  onDays([
    [0, 0, 2],
    [3, 0],
    [8, 9000],
    [last, 9000],
  ]);

test("a week ends at the account's own time, however late it was used", () => {
  assert.equal(replayClaude(lateUse(9.5), trial(1, 0), 0), null);
  assert.equal(
    replayClaude(lateUse(8.5), trial(1, 0), 0)?.at,
    start + 8.5 * day
  );
});

test("the first date that any reading shows tells every end of a week", () => {
  // It shows on day 10 and says day 17, so the week also ends on days 3 and 10.
  // Counted from the first use, it would end on day 8.
  const shown: Day = [10.5, 0, 17];
  const fits = onDays([[0, 0], [1, 9000], [4, 9000], shown]);
  assert.equal(replayClaude(fits, trial(1, 0), 0), null);
  const again = onDays([[0, 0], [1, 9000], [4, 9000], [9, 9000], shown]);
  assert.equal(replayClaude(again, trial(1, 0), 0)?.at, start + 9 * day);
});

test("a week that never shows a date lasts seven days from its first use", () => {
  const used: Day[] = [
    [0, 0],
    [1, 9000],
    [5, 500],
  ];
  const later = onDays([...used, [8.5, 9000]]);
  assert.equal(replayClaude(later, trial(1, 0), 0), null);
  const early = onDays([...used, [7.5, 9000]]);
  assert.equal(replayClaude(early, trial(1, 0), 0)?.at, start + 7.5 * day);
});

test("a week for one model that never shows a date ends with the common week", () => {
  const used: Day[] = [
    [0, 0, 3],
    [1, 9000, 3],
    [4, 9000, 10],
  ];
  const fable = [0, 0, 0];
  assert.equal(replayClaude(onDays(used, fable), trial(1, 0), 0), null);
  const again = onDays([...used, [9, 9000, 10]], fable);
  assert.equal(replayClaude(again, trial(1, 0), 0)?.at, start + 9 * day);
});

test("the week of a new account ends with that of the one it copies", () => {
  const twice = { ...trial(2, 0), headcount: 2 };
  const used: Day[] = [
    [0, 0, 2],
    [1, 9000, 2],
    [3, 9000, 9],
  ];
  assert.equal(replayClaude(onDays(used), twice, 0), null);
  const again = onDays([...used, [8.5, 9000, 9]]);
  assert.equal(replayClaude(again, twice, 0)?.at, start + 8.5 * day);
});

test("a session in use at the opening ends when a later reading says so", () => {
  // It ends in minute 200. Only the first reading lacks the date.
  const origin = start - 100 * minute;
  const result = minutes(220, (at, index) => {
    const [first, second] = [index < 200, index >= 210];
    const used = first ? 9000 : Number(second) * 3000;
    const own = route(at, [used, 0], "a", "opus", origin);
    const windows = own.windows.map((w, i) =>
      i === 0 && index === 0 ? { ...w, resetAt: null } : w
    );
    return [{ ...own, windows }];
  });
  assert.ok(!("reason" in result), JSON.stringify(result));
  assert.equal(replayClaude(result.steps, trial(1, 0), 0), null);
});

test("a new account starts without the session of the one it copies", () => {
  // The session of account a ends in minute 100. The work comes before that and
  // again after it.
  const result = minutes(120, (at, index) => {
    const used = (index >= 50 && index < 100) || index >= 110 ? 9000 : 0;
    const origin = start - 200 * minute;
    return [route(at, [used, 0], "a", "opus", origin)];
  });
  assert.ok(!("reason" in result));
  const twice = { ...trial(2, 0), headcount: 2 };
  assert.equal(replayClaude(result.steps, twice, 0)?.at, start + 110 * minute);
});

test("independent refills in one minute restore credit in timestamp order", () => {
  const result = minutes(2, (at, i) =>
    [40_000, 10_000].map((offset, index) => {
      const slot = index === 0 ? "b" : "a";
      const used = slot === "b" ? 5002 : 4999;
      return route(
        at,
        [i ? 0 : used, 0],
        slot,
        "opus",
        start + offset - 300 * minute
      );
    })
  );
  assert.ok(!("reason" in result));
  assert.deepEqual(
    result.steps.map((s) => [s.at - start, ...s.debit]),
    [
      [0, 0, 0, 0, 0],
      [9999, 0, 0, 3, 0],
      [39_999, 12, 0, 0, 0],
      [minute, 0, 0, 0, 0],
    ]
  );
  // Only A has three points available. It must refill before it can
  // take B's twelve-point load. One more point held fails at A's close.
  assert.equal(replayClaude(result.steps, trial(2, 0.4998), 0), null);
  assert.equal(
    replayClaude(result.steps, trial(2, 0.4999), 0)?.at,
    start + 9999
  );
});

test("a disabled route supplies neither streams nor an extra balance", () => {
  const down = { ...route(start, [0, 0]), healthy: false, streams: 1 };
  const live = route(start, [0, 0], "a", "sonnet");
  assert.equal(check(down, { ...live, healthy: false }), refusal.model);
  assert.equal(check({ ...down, healthy: true }, live), refusal.model);
  assert.equal(check(down, { ...live, model: down.model }), refusal.duplicate);
  const measured = minutes(2, (at, i) => [
    { ...route(at, [0, 10 * i]), healthy: false, streams: 1 },
    route(at, [0, 10 * i], "a", "sonnet"),
  ]);
  assert.ok(!("reason" in measured));
  assert.equal(replayClaude(measured.steps, trial(1, 0), 0), null);
});
