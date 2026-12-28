// An account that waits after its provider refused a request. Its use and limits
// are still read, so it costs the pool no figures.
import assert from "node:assert/strict";

import { test } from "vitest";

import { patternOf, recapture } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { inventory, session, week } from "../src/claude-inventory.ts";
import { replayClaude } from "../src/claude-replay.ts";
import { measureUsage } from "../src/claude-usage.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import { planReadings } from "../src/plan-readings.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { growthBreach, projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { markWaiting } from "../src/waiting-accounts.ts";
import { bookedPool, capturedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const hour = 60 * minute;
const day = 24 * hour;

const pool = {
  accounts: 4,
  booked: 30,
  busy: 0.25,
  real: 20,
  running: 2,
  weekEnds: 11 * hour + 2000,
  weeks: 2,
} as const;
const pools = {
  Claude: { ...pool, provider: "claude" },
  "Codex with five hours": { ...pool, joined: true, provider: "codex" },
  "Codex with a week alone": { ...pool, provider: "codex", weekOnly: true },
} as const satisfies Record<string, BookedPool>;
type Name = keyof typeof pools;
const names: readonly Name[] = [
  "Claude",
  "Codex with five hours",
  "Codex with a week alone",
];

const figuresOf = (
  history: readonly Reading[],
  { accounts, provider }: BookedPool,
  named = "slot-0"
) => {
  // The recorder without a database names an account as it is.
  const evidence = evidenceFor(history, accounts, provider, named);
  const { request, verify } = prepareCapacity(evidence, [], false, true);
  const [stage] = projectCapacity(request, verify, "exhausted").stages;
  const row = stage?.providers[0];
  const count = row?.required ?? row?.minimumAccounts;
  assert.ok(count !== undefined && count !== null, row?.reason ?? "no figures");
  const [dial] = gaugeView(prepareCapacity(evidence, [], true)).providers;
  assert.ok(dial && "sparePercent" in dial, JSON.stringify(dial));
  return {
    breach: growthBreach(request, provider, verify)?.breach,
    count,
    spare: dial.sparePercent,
  };
};

const usual = new Map<Name, ReturnType<typeof figuresOf>>();
const withoutWaits = (name: Name) => {
  const known =
    usual.get(name) ?? figuresOf(bookedPool(pools[name]), pools[name]);
  usual.set(name, known);
  return known;
};

// The second Tuesday of the closed weeks, during the working day.
const noon = start + 8 * day + 12 * hour;
const lasting =
  (from: number, length: number, ...accounts: readonly number[]) =>
  (at: number, account: number) =>
    accounts.includes(account) && at >= from && at < from + length;

const waits = {
  "for one minute": { at: lasting(noon, minute, 1), together: 1 },
  "for a minute several times a day": {
    at: (at: number, account: number) =>
      account === 1 && (at - start) % (2 * hour) < minute,
    together: 1,
  },
  "for three hours": { at: lasting(noon, 3 * hour, 1), together: 1 },
  "for three hours, being the one that the prices name": {
    at: lasting(noon, 3 * hour, 0),
    together: 1,
  },
  "in the last hour of every five": {
    at: (at: number, account: number) =>
      account === 1 && (at - start) % session >= session - hour,
    together: 1,
  },
  "together with another": {
    at: lasting(noon, 20 * minute, 1, 2),
    together: 2,
  },
} as const;

for (const name of names) {
  test.each(Object.entries(waits))(
    `${name}: an account that waits %s costs no figures`,
    (_when, { at, together }) => {
      const before = withoutWaits(name);
      const now = figuresOf(
        bookedPool({ ...pools[name], waits: at }),
        pools[name]
      );
      // Never fewer accounts, nor more than waited at the same time.
      assert.ok(
        now.count >= before.count && now.count <= before.count + together,
        `${now.count} for ${before.count}`
      );
      // A wait is no spare room. One point is what whole percents can move.
      assert.ok(
        now.spare <= before.spare + 1,
        `${now.spare} for ${before.spare}`
      );
    }
  );

  test(`${name}: all accounts can wait at once`, () => {
    const before = withoutWaits(name);
    const at = lasting(noon, 3 * minute, 0, 1, 2, 3);
    const now = figuresOf(
      bookedPool({ ...pools[name], waits: at }),
      pools[name]
    );
    assert.ok(now.count >= before.count, `${now.count} for ${before.count}`);
    assert.ok(now.count <= before.count + 4);
  });

  test.each([
    ["the one that the prices name", [0]],
    ["another", [1]],
    ["every one", [0, 1, 2, 3]],
  ])(`${name}: %s can wait in the newest minute`, (_who, accounts) => {
    const last = start + 2 * week + 28 * minute;
    const own = {
      ...pools[name],
      waits: lasting(last, hour, ...accounts),
    };
    const history = bookedPool(own);
    const latest = history.at(-1);
    assert.equal(
      latest?.routes.filter((r) => !r.healthy).length,
      accounts.length
    );
    assert.deepEqual(figuresOf(history, own), withoutWaits(name));
  });
}

test.each(names)(
  "%s: the forecast says how many accounts take a request now",
  (name) => {
    const { accounts, provider } = pools[name];
    const rowOf = (...waiting: readonly number[]) => {
      const last = start + 2 * week + 28 * minute;
      const own = { ...pools[name], waits: lasting(last, hour, ...waiting) };
      const { request, verify } = prepareCapacity(
        evidenceFor(bookedPool(own), accounts, provider, "slot-0"),
        [],
        false,
        true
      );
      return projectCapacity(request, verify, "exhausted").stages[0]
        ?.providers[0];
    };
    for (const waiting of [[], [1], [0, 2]]) {
      const row = rowOf(...waiting);
      assert.equal(row?.healthy, accounts - waiting.length);
      assert.equal(row.paid, accounts);
    }
  }
);

test("a pool that runs short still warns while an account waits now and then", () => {
  const short: BookedPool = { ...pools.Claude, accounts: 2, busy: 1.1 };
  const before = figuresOf(bookedPool(short), short);
  assert.equal(before.breach, true);
  const waiting = { ...short, waits: lasting(noon, 5 * minute, 1) };
  assert.equal(figuresOf(bookedPool(waiting), short).breach, true);
});

// The capture replaces the names of accounts and limits.
const withoutNames = (row: Reading) =>
  row.routes.map((r) => [
    r.connected,
    r.healthy,
    r.unavailable,
    r.windows.map((w) => [w.remaining, w.reserved, w.resetAt]),
  ]);

test.each(names)(
  "%s: the real capture stores a wait as the made-up one",
  async (name) => {
    const own = { ...pools[name], waits: lasting(start + hour, 5 * minute, 1) };
    const stored = await capturedPool(own, 90);
    const made = bookedPool(own).slice(0, stored.length);
    assert.deepEqual(stored.map(withoutNames), made.map(withoutNames));
    // An account whose five hours end in between has no limits in that minute.
    const waiting = stored.filter((row) =>
      row.routes.some((r) => !r.healthy && r.windows.length > 0)
    );
    assert.equal(waiting.length, 5);
  }
);

// Two accounts whose five hours are used like this, minute by minute. The second
// one waits in the last minute.
const waitsLast = (used: readonly (readonly [number, number])[]) => {
  const rows = markWaiting(
    ["claude"],
    used.map(([a, b], i) => {
      const at = start + i * minute;
      const healthy = i < used.length - 1;
      return sample(at, [
        route(at, [a, 0], "a"),
        { ...route(at, [b, 0], "b"), healthy },
      ]);
    })
  );
  const [first] = rows;
  assert.ok(first);
  const inspect = inventory(first);
  assert.ok(!("reason" in inspect));
  const frames = rows.map((row) => {
    const frame = inspect(row, 1);
    assert.ok(!("reason" in frame), JSON.stringify(frame));
    return frame;
  });
  const to = start + (used.length - 1) * minute + 1;
  const usage = measureUsage(frames, [{ from: start, to }], () => 1);
  assert.ok(!("reason" in usage));
  return (accountCount: number, ignoresWaits = false) =>
    replayClaude(
      usage.steps,
      {
        accountCount,
        headcount: 1,
        peaks: [],
        provider: "claude",
        reserve: 0.2,
        sharedCapacity: false,
        weeklyDemand: 0,
      },
      0,
      undefined,
      ignoresWaits
    );
};

test("a waiting account takes no work of the others, and an added one does", () => {
  const fits = waitsLast([
    [0, 0],
    [5000, 0],
    [9000, 0],
  ]);
  assert.equal(fits(2)?.at, start + 2 * minute);
  assert.equal(fits(2, true), null);
  assert.equal(fits(3), null);
});

test("a waiting account keeps the work that still ran on it", () => {
  const fits = waitsLast([
    [0, 0],
    [7000, 0],
    [7000, 4000],
  ]);
  assert.equal(fits(2), null);
});

// Contradicting balances also leave every account of the provider unhealthy.
test("accounts that claim the same limit still get no number", () => {
  const own = pools.Claude;
  const history = bookedPool(own);
  const last = history.at(-1);
  assert.ok(last);
  const claimed = last.routes[0]?.windows;
  const conflicting = recapture(
    last,
    last.routes.map((r) => ({
      ...r,
      healthy: false,
      windows: claimed ?? [],
    })),
    new Map()
  );
  const rows = [...history.slice(0, -1), conflicting];
  const evidence = evidenceFor(rows, own.accounts, own.provider, "slot-0");
  const { request, verify } = prepareCapacity(evidence, [], false, true);
  const [stage] = projectCapacity(request, verify, "exhausted").stages;
  assert.equal(stage?.providers[0]?.required, null);
});

// Two models, one of which every provider refuses for as long as this lasts.
const refusing = (row: Reading, cache: LayoutCache) =>
  recapture(
    row,
    row.routes.map((r) =>
      r.model === "claude-sonnet-5-6" ? { ...r, healthy: false } : r
    ),
    cache
  );

test.each([
  ["in a closed week", noon],
  ["in the newest minute", start + 2 * week + 28 * minute],
])(
  "a model that every account refuses stays out while one waits %s",
  (_when, from) => {
    const own = { ...pools.Claude, models: 2 };
    const cache: LayoutCache = new Map();
    const before = bookedPool(own).map((row) => refusing(row, cache));
    const now = bookedPool({ ...own, waits: lasting(from, hour, 1) }).map(
      (row) => refusing(row, cache)
    );
    const usualFigures = figuresOf(before, own);
    const figures = figuresOf(now, own);
    assert.ok(figures.count >= usualFigures.count);
    assert.ok(figures.count <= usualFigures.count + 1);
  }
);

const waitingRoutes = (rows: readonly Reading[]) =>
  rows.flatMap((row) =>
    row.routes.filter((r) => !r.healthy && r.windows.length > 0)
  ).length;

// One Codex account also has a limit of 30 days.
test("Codex accounts with other limits keep their own rule", () => {
  const own = {
    ...pools["Codex with a week alone"],
    waits: lasting(noon, hour, 1),
  };
  const cache: LayoutCache = new Map();
  const stored = bookedPool(own).map((row) =>
    recapture(
      row,
      row.routes.map((r) => ({
        ...r,
        windows: r.windows.flatMap((w) =>
          r.account === "slot-0"
            ? [
                w,
                {
                  ...w,
                  bucket: `${w.bucket}00`,
                  periodMs: 30 * day,
                  resetAt: start + 30 * day,
                },
              ]
            : [w]
        ),
      })),
      cache
    )
  );
  const { countsCodex, rows } = planReadings(stored);
  assert.equal(countsCodex, false);
  assert.ok(waitingRoutes(stored) > 0);
  assert.equal(waitingRoutes(rows), waitingRoutes(stored));
});

const end = start + 2 * week + 30 * minute;
// The others serve all its requests, also in the ready minutes between.
const refusedFor = (
  length: number,
  waitsAt: (at: number) => boolean = () => true
) => ({
  serves: (at: number, account: number) => account !== 1 || at < end - length,
  waits: (at: number, account: number) =>
    account === 1 && at >= end - length && waitsAt(at),
});

test.each(names)("%s: an account counts however long it waits now", (name) => {
  const own = { ...pools[name], ...refusedFor(26 * hour) };
  figuresOf(bookedPool(own), own);
});

test("a wait right after days without a reading costs no figures", () => {
  // It ends on the third day of the open week, two days of which lack it.
  const now = start + 2 * week + 3 * day;
  const own: BookedPool = {
    ...pools.Claude,
    waits: (at, account) => account === 1 && at >= now - 2 * minute,
    weeks: 3,
  };
  const cache: LayoutCache = new Map();
  const history = bookedPool(own)
    .filter((row) => row.at < now)
    .map((row) =>
      row.at >= now - 50 * hour && row.at < now - 2 * minute
        ? recapture(
            row,
            row.routes.map((r) =>
              r.account === "slot-1"
                ? { ...r, connected: false, healthy: false, windows: [] }
                : r
            ),
            cache
          )
        : row
    );
  assert.equal(waitingRoutes(history.slice(-1)), 1);
  figuresOf(history, own);
});

// Held for a minute after each refusal, and tried again in the next one.
test("an account that is tried again every minute gets no work in between", () => {
  const rows = bookedPool({
    ...pools.Claude,
    ...refusedFor(week, (at) => Math.floor((at - start) / minute) % 2 === 0),
  });
  const { rows: read } = planReadings(rows);
  const [from, to] = [end - 30 * hour, end - 29 * hour];
  const own = read
    .filter((row) => row.at >= from && row.at < to)
    .flatMap((row) => row.routes.filter((r) => r.account === "slot-1"));
  assert.ok(own.length > 50);
  assert.ok(own.every((r) => r.waits === true));
});

// One account waits, is ready for a while, and waits again.
const marksOf = (ready: number, used: number) => {
  const rows = Array.from({ length: ready + 2 }, (_, i) => {
    const at = start + i * minute;
    const healthy = i > 0 && i <= ready;
    return sample(at, [
      { ...route(at, [i > ready / 2 ? used : 0, 0], "a"), healthy },
    ]);
  });
  return markWaiting(["claude"], rows).map(
    (row) => row.routes[0]?.waits === true
  );
};

test("ready minutes belong to a wait only if they are few and unused", () => {
  assert.ok(marksOf(9, 0).every(Boolean));
  // Less than a percent can be rounding.
  assert.ok(marksOf(9, 99).every(Boolean));
  assert.equal(marksOf(9, 100).filter(Boolean).length, 2);
  assert.equal(marksOf(10, 0).filter(Boolean).length, 2);
});

test("a wait leaves a refused model out", () => {
  const rows = [true, false].map((ready, i) => {
    const at = start + i * minute;
    return sample(at, [
      { ...route(at, [0, 0], "a", "opus"), healthy: ready },
      { ...route(at, [0, 0], "a", "sonnet"), healthy: false },
    ]);
  });
  const [before, after] = markWaiting(["claude"], rows).map((row) =>
    row.routes.map((r) => [r.model, r.healthy, r.waits === true])
  );
  assert.deepEqual(before, [
    ["opus", true, false],
    ["sonnet", false, false],
  ]);
  assert.deepEqual(after, [
    ["opus", true, true],
    ["sonnet", false, true],
  ]);
});

const readWaiting = (used: readonly number[]) =>
  markWaiting(
    ["claude"],
    [sample(start, [{ ...route(start, used, "a"), healthy: false }])]
  ).flatMap((row) => row.routes.map((r) => [r.healthy, r.waits === true]));

test("a limit with less than a percent left lifts the block, not the health", () => {
  assert.deepEqual(readWaiting([9900, 0]), [[true, true]]);
  assert.deepEqual(readWaiting([9901, 0]), [[true, false]]);
  assert.deepEqual(readWaiting([0, 9901]), [[true, false]]);
  // Opus, Sonnet, OAuth apps, Cowork and Fable have weeks of their own.
  assert.deepEqual(readWaiting([0, 0, 0, 0, 0, 0, 10_000]), [[true, true]]);
});

// The second account took 5000 and 4950 of its five hours. The plan gives the
// first of these to the other one, so it has room left where the limit ran empty.
test.each([
  ["an empty limit leaves the account to the plan", 9950, true],
  ["a limit with room keeps it out", 9890, false],
])("a wait in a closed week: %s", (_what, used, fits) => {
  const plan = waitsLast([
    [0, 0],
    [0, 5000],
    [0, used],
    [3040, used],
  ]);
  assert.equal(plan(2, true), null);
  assert.equal(plan(2) === null, fits);
});

test("waits at many different times leave the minutes few layouts", () => {
  const rows = bookedPool({
    ...pools.Claude,
    waits: (at, account) =>
      (Math.floor((at - start) / minute) * 7 + account * 5) % 9 < 3,
  });
  const { rows: read } = planReadings(rows);
  assert.ok(read.filter((row) => row.routes.some((r) => r.waits)).length > 999);
  assert.ok(new Set(read.map((row) => patternOf(row))).size < 20);
});

// The five hours, or else the week, of one account are used up. It is refused
// until they end.
test.each(names)(
  "%s: an account whose limit is empty changes nothing by waiting for its end",
  (name) => {
    const from = start + 2 * week + 10 * minute;
    const cache: LayoutCache = new Map();
    const emptied = (healthy: boolean) =>
      bookedPool(pools[name]).map((row) =>
        row.at < from
          ? row
          : recapture(
              row,
              row.routes.map((r) =>
                r.account === "slot-1" && r.windows.length > 0
                  ? {
                      ...r,
                      healthy,
                      windows: r.windows.map((w, i) =>
                        i === 0
                          ? {
                              ...w,
                              remaining: 0,
                              reserved: 0,
                              resetAt: w.resetAt ?? from + 4 * hour,
                            }
                          : w
                      ),
                    }
                  : r
              ),
              cache
            )
      );
    const own = pools[name];
    const shownBy = (history: readonly Reading[]) => {
      const evidence = evidenceFor(
        history,
        own.accounts,
        own.provider,
        "slot-0"
      );
      const { request, verify } = prepareCapacity(evidence, [], false, true);
      const { stages } = projectCapacity(request, verify, "exhausted");
      return {
        healthy: stages.flatMap((s) => s.providers.map((p) => p.healthy)),
        rest: [
          stages.map((stage) => ({
            ...stage,
            providers: stage.providers.map(({ healthy: _now, ...row }) => row),
          })),
          gaugeView(prepareCapacity(evidence, [], true)).providers,
        ],
      };
    };
    const waiting = emptied(false);
    assert.equal(waitingRoutes(waiting.slice(-1)), 1);
    figuresOf(waiting, own);
    const [now, ready] = [shownBy(waiting), shownBy(emptied(true))];
    // Every number and every word, but how many take a request now.
    assert.deepEqual(now.rest, ready.rest);
    assert.deepEqual(now.healthy, [own.accounts - 1]);
    assert.deepEqual(ready.healthy, [own.accounts]);
  }
);
