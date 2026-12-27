// Idle accounts, sessions dated moments late and one account that cannot be
// read. None of them may hide the pool's figures.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { GaugeView } from "health-contract/gauges";
import { test } from "vitest";

import { bridgeReadings } from "../src/bridged-readings.ts";
import { recapture, withoutAccounts } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { limit, week } from "../src/claude-inventory.ts";
import { gaugeView, observation } from "../src/gauge-projection.ts";
import { gaugePlan, reuseGauges } from "../src/gauge-reuse.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { paidUsage } from "../src/readings.ts";
import type { Reading } from "../src/readings.ts";
import { minute, start } from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";
import type { Pool } from "./session-pools.ts";

const minutes = week / minute;

const gaugeOf = (evidence: Evidence) => {
  const [row] = gaugeView(prepareCapacity(evidence, [], true)).providers;
  assert.ok(row);
  // A page refuses the whole answer when one row does not fit the contract.
  Schema.decodeUnknownSync(GaugeView)({ providers: [row] });
  return row;
};
const shareOf = (evidence: Evidence) => {
  const row = gaugeOf(evidence);
  assert.ok("sparePercent" in row, JSON.stringify(row));
  // The time of a reading is no figure. Everything else has to match.
  const { observedAt, expiresAt, ...figures } = row;
  return { ...figures, lifetime: expiresAt - observedAt };
};
const forecastOf = (evidence: Evidence) => {
  const { request, verify } = prepareCapacity(evidence, [], false, true);
  const [stage] = projectCapacity(request, verify, "exhausted").stages;
  const [row] = stage?.providers ?? [];
  assert.ok(row);
  return row;
};
const shows = (row: Reading, at = row.at) =>
  "expiresAt" in observation({ inventoryNow: row, now: at }, "claude");

const roundUp = (end: number) => (minute - (end % minute)) % minute;
const ahead = (lead: number) => () => lead;

test.each([2, 5, 19])(
  "%i accounts with ordinary idle times show the dial every minute and size the pool",
  (accounts) => {
    const weeks = accounts > 5 ? 2 : 4;
    const pool = { accounts, late: roundUp, people: accounts, weeks };
    const { history, burn } = readPool(pool);
    const idle = history.filter((row) =>
      row.routes.some((r) => r.windows[0]?.resetAt === null)
    );
    assert.ok(idle.length > history.length / 10);
    assert.ok(
      bridgeReadings(history).every(
        (row) => shows(row) && shows(row, row.at + 59_999)
      )
    );
    const evidence = evidenceFor(history, accounts);
    assert.equal(shareOf(evidence).weeks, weeks);
    const { quality, required } = forecastOf(evidence);
    assert.equal(quality, "ready");
    // No plan can serve the heaviest week with less than its own total.
    const least = Math.max(...burn.slice(0, weeks)) / (limit * 0.8);
    assert.ok((required ?? 0) >= Math.ceil(least));
  }
);

test.each([
  ["rounds up to the minute", roundUp],
  ["runs a second ahead", ahead(1000)],
  ["runs a minute ahead", ahead(minute)],
])("a provider that %s changes no figure", (_name, late) => {
  for (const [accounts, seed] of [
    [2, 1],
    [5, 2],
  ] as const) {
    const read = (pool: Partial<Pool>) =>
      evidenceFor(
        readPool({ accounts, people: 5, seed, weeks: 2, ...pool }).history,
        5
      );
    const [punctual, dated] = [read({}), read({ late })];
    assert.deepEqual(shareOf(dated), shareOf(punctual));
    assert.equal(forecastOf(dated).required, forecastOf(punctual).required);
  }
});

test("a session dated into the next week leaves both weeks readable", () => {
  for (const late of [minute / 2, minute]) {
    const { history } = readPool({
      accounts: 2,
      late: ahead(late),
      opens: start + week - 40_000,
      people: 5,
      weeks: 2,
    });
    const row = forecastOf(evidenceFor(history, 5));
    assert.equal(row.quality, "ready");
  }
  // The same just before the last week closes.
  const { history } = readPool({
    accounts: 2,
    late: ahead(minute),
    opens: start + 2 * week - 40_000,
    people: 5,
    weeks: 2,
  });
  assert.equal(forecastOf(evidenceFor(history, 5)).quality, "ready");
});

test("a reset over a minute late still counts for nothing", () => {
  const { history } = readPool({
    accounts: 2,
    extra: 1,
    late: ahead(minute + 60_000),
    people: 5,
    weeks: 1,
  });
  assert.ok(!history.every((row) => shows(row)));
});

const unreadCases = [
  ["for five minutes", (i: number) => Math.abs(i - 1.5 * minutes) < 3, false],
  ["for five minutes a week", (i: number) => i % minutes < 5, false],
  ["since yesterday", (i: number) => i > 3 * minutes - 1440, true],
  ["now", (i: number) => i > 3 * minutes + 20, true],
  ["for all three weeks", () => true, true],
] as const;

test.each(unreadCases)(
  "an account unread %s leaves an honest bound for the others",
  (_name, unread, now) => {
    const pool = { accounts: 5, people: 5, weeks: 3 };
    const full = evidenceFor(readPool(pool).history, 5);
    const odd = evidenceFor(
      readPool({ ...pool, unread: (i, a) => a === 0 && unread(i) }).history,
      5
    );
    const bound = shareOf(odd);
    assert.equal(bound.upperBound, true);
    assert.equal(bound.weeks, 3);
    assert.ok(bound.sparePercent >= shareOf(full).sparePercent);
    assert.deepEqual(
      bound.accounts,
      now ? { measured: 4, unknown: 1 } : undefined
    );
    const { required, minimumAccounts, healthy, paid } = forecastOf(odd);
    assert.equal(required, null);
    assert.ok(
      minimumAccounts !== undefined &&
        minimumAccounts <= (forecastOf(full).required ?? 0)
    );
    assert.deepEqual([healthy, paid], [now ? 4 : 5, 5]);
  }
);

// The minutes of an unread account, as they are stored for one that is read and
// left out because use beyond its plan would be paid.
const leftOut = (history: readonly Reading[]) => {
  const cache: LayoutCache = new Map();
  return history.map((row) =>
    row.routes.some((r) => r.unavailable === true)
      ? recapture(
          row,
          row.routes.map(({ unavailable, ...r }) =>
            unavailable === true
              ? {
                  ...r,
                  connected: false,
                  healthy: false,
                  hold: { kind: paidUsage },
                }
              : { ...r }
          ),
          cache
        )
      : row
  );
};
test.each(unreadCases)(
  "an account left out because of paid use %s plans like an unread one",
  (_name, unread) => {
    const { history } = readPool({
      accounts: 5,
      people: 5,
      weeks: 3,
      unread: (i, a) => a === 0 && unread(i),
    });
    const out = leftOut(history);
    assert.ok(out.some((row) => row.routes.some((r) => r.hold)));
    const [today, held] = [evidenceFor(history, 5), evidenceFor(out, 5)];
    assert.deepEqual(shareOf(held), shareOf(today));
    assert.deepEqual(forecastOf(held), forecastOf(today));
  }
);

test("an unread account without a five-hour limit frees the others' sessions", () => {
  const pool = {
    accounts: 2,
    people: 5,
    sessionCost: 20,
    weeklyOnly: 1,
    weeks: 2,
  };
  const full = evidenceFor(readPool(pool).history, 5);
  for (const unread of [
    (i: number) => i % minutes < 5,
    (i: number) => i > 2 * minutes - 100,
    () => true,
  ]) {
    const odd = evidenceFor(
      readPool({ ...pool, unread: (i, a) => a === 1 && unread(i) }).history,
      5
    );
    const bound = shareOf(odd);
    assert.ok(bound.sparePercent >= shareOf(full).sparePercent);
    // It could take any work that a session holds back.
    assert.equal(bound.window, "week");
    assert.ok(
      (forecastOf(odd).minimumAccounts ?? 0) <= (forecastOf(full).required ?? 0)
    );
  }
});

test("work that moved away from an unread account is no growth", () => {
  const pool = {
    accounts: 5,
    people: 5,
    // The first account hands its work to the next ones, week by week.
    rate: (number: number, account: number) => {
      const weeks = Math.max(0, Math.min(3, number));
      return account === 0 ? 3 - weeks : 2 + (account <= weeks ? 1 : 0);
    },
  };
  const full = evidenceFor(readPool(pool).history, 5);
  const odd = evidenceFor(
    readPool({ ...pool, unread: (i, a) => a === 0 && i > 4 * minutes }).history,
    5
  );
  const bound = shareOf(odd);
  assert.equal(bound.weeks, 4);
  assert.ok(bound.sparePercent >= shareOf(full).sparePercent);
  assert.ok(
    (forecastOf(odd).minimumAccounts ?? 0) <= (forecastOf(full).required ?? 0)
  );
});

test("work that moved away from an account removed since is no growth", () => {
  const { history } = readPool({
    accounts: 5,
    people: 5,
    rate: (number, account) => {
      const weeks = Math.max(0, Math.min(3, number));
      return account === 0 ? 3 - weeks : 2 + (account <= weeks ? 1 : 0);
    },
    unread: (i, a) => a === 0 && Math.abs(i - 1.5 * minutes) < 3,
  });
  const remove = withoutAccounts("claude", new Set(["account-0"]));
  const rows = bridgeReadings(history).map((row) =>
    row.at < start + 4 * week ? row : remove(row)
  );
  const evidence = evidenceFor(rows, 5, "claude", "account-1");
  // Four accounts hold what the whole pool used in its heaviest week.
  assert.equal(shareOf(evidence).additional, 0);
  assert.ok((forecastOf(evidence).minimumAccounts ?? 0) <= 4);
});

// The page asks until the next capture.
const lateShare = (rows: readonly Reading[]) => {
  const evidence = evidenceFor(rows, 5);
  return shareOf({ ...evidence, now: evidence.now + 59_000 });
};

test("a minute missing just before a week closes, or just now, costs nothing", () => {
  const pool = { accounts: 5, people: 5, weeks: 2 };
  const full = readPool(pool).history;
  const last = full.findLastIndex((row) => row.at < start + 2 * week);
  const missing = new Set([last, full.length - 1]);
  const { history } = readPool({
    ...pool,
    unread: (i, a) => a === 1 && missing.has(i),
  });
  assert.deepEqual(lateShare(history), lateShare(full));
});

test("an account unread when a week opens leaves the plan alone", () => {
  const pool = { accounts: 5, people: 5, weeks: 2 };
  const { history } = readPool({
    ...pool,
    unread: (i, a) => a === 1 && Math.abs(i - 2 * minutes) < 5,
  });
  const full = evidenceFor(readPool(pool).history, 5);
  const bound = shareOf(evidenceFor(history, 5));
  assert.equal(bound.accounts, undefined);
  assert.ok(bound.sparePercent >= shareOf(full).sparePercent);
});

test("a minute missing just before a late date costs nothing", () => {
  const pool = {
    accounts: 5,
    late: ahead(45_000),
    people: 5,
    weeks: 2,
  };
  const full = readPool(pool).history;
  const refilled = full.findIndex((row, i) => {
    const reset = row.routes[1]?.windows[0]?.resetAt;
    const last = full[i - 1]?.routes[1]?.windows[0]?.resetAt;
    return i > 5000 && last !== undefined && last !== null && reset !== last;
  });
  assert.ok(refilled > 0);
  const { history } = readPool({
    ...pool,
    unread: (i, a) => a === 1 && i === refilled - 1,
  });
  const [odd, usual] = [history, full].map((rows) => evidenceFor(rows, 5));
  assert.ok(odd && usual);
  assert.equal(shareOf(odd).upperBound, undefined);
  assert.equal(shareOf(odd).sparePercent, shareOf(usual).sparePercent);
  assert.equal(forecastOf(odd).required, forecastOf(usual).required);
});

test("without any account read the page still counts them", () => {
  const { history } = readPool({
    accounts: 4,
    people: 5,
    unread: (i) => i > 2 * minutes,
    weeks: 2,
  });
  assert.deepEqual(gaugeOf(evidenceFor(history, 5)), {
    accounts: { measured: 0, unknown: 4 },
    observedAt: history.at(-1)?.at,
    provider: "claude",
    state: "unavailable",
  });
});

test("a team of two gets no bound, only the count of accounts not measured", () => {
  const { history } = readPool({
    accounts: 5,
    people: 2,
    unread: (i, a) => a === 0 && i > 2 * minutes,
    weeks: 2,
  });
  const latest = history.at(-1);
  assert.deepEqual(gaugeOf(evidenceFor(history, 2)), {
    accounts: { measured: 4, unknown: 1 },
    observedAt: latest?.at,
    provider: "claude",
    state: "unavailable",
  });
});

test("the last answer of an account stands in for one missing minute", () => {
  const pool = { accounts: 5, people: 5, weeks: 2 };
  const full = evidenceFor(readPool(pool).history, 5);
  const last = full.history.length - 1;
  const odd = evidenceFor(
    readPool({
      ...pool,
      unread: (i, a) => a === 0 && (i % 1000 === 500 || i === last),
    }).history,
    5
  );
  assert.deepEqual(shareOf(odd), shareOf(full));
  assert.equal(forecastOf(odd).required, forecastOf(full).required);
});

test("no reset time with some of the limit used changes no figure", () => {
  const { history } = readPool({ accounts: 5, people: 5, weeks: 2 });
  const latest = history.at(-1);
  assert.ok(latest);
  const routes = latest.routes.map((r, i) => ({
    ...r,
    windows: r.windows.map((w, j) =>
      i === 0 && j === 0 ? { ...w, remaining: 9000, resetAt: null } : w
    ),
  }));
  const odd = [...history.slice(0, -1), recapture(latest, routes, new Map())];
  // Refusing the reading would show the minute somebody starts.
  const [before, after] = [history, odd].map((rows) => evidenceFor(rows, 5));
  assert.ok(before && after);
  assert.deepEqual(shareOf(after), shareOf(before));
  assert.equal(forecastOf(after).required, forecastOf(before).required);
});

test.each([2, 5])(
  "the page of a team of %i does not show that a session has started",
  (people) => {
    const pool = { accounts: people, extra: 700, people, weeks: 2 };
    const idle = readPool({ ...pool, quietFrom: 2 * minutes }).history;
    const quiet = idle.at(-1);
    assert.equal(
      quiet?.routes.every((r) => r.windows[0]?.resetAt === null),
      true
    );
    const steady = shareOf(evidenceFor(idle, people));
    for (const late of [undefined, roundUp, ahead(minute)]) {
      const { history } = readPool({
        ...pool,
        ...(late !== undefined && { late }),
      });
      const starts = history.flatMap((row, i) => {
        const before = history[i - 1];
        const started =
          i > 2 * minutes &&
          before !== undefined &&
          row.routes.some(
            (r, a) =>
              r.windows[0]?.resetAt !== null &&
              before.routes[a]?.windows[0]?.resetAt === null
          );
        return started ? [i] : [];
      });
      const [first] = starts;
      assert.ok(first !== undefined);
      const opening = [first - 1, first, first + 1].map((i) =>
        evidenceFor(history.slice(0, i + 1), people)
      );
      for (const evidence of opening) {
        assert.deepEqual(shareOf(evidence), steady);
      }
      // The page also shows how old the replay is.
      const [before] = opening;
      assert.ok(before);
      const { roster, policy } = before;
      const context = (now: number) => ({
        now,
        policy,
        roster: { ...roster, cutoff: null },
      });
      const plan = gaugePlan(
        gaugeView(prepareCapacity(before, [], true)),
        context(before.now),
        before.history.at(-1)
      );
      const live = history.slice(first - 1, first + 2);
      const again = reuseGauges(plan, context(live.at(-1)?.at ?? 0), live);
      assert.equal(again?.projectedAt, before.now);
    }
  }
);

// Codex always dates both limits, and each period joins the next.
const codexPool = (lead: number) => {
  const origin = start - 10 * week;
  const [short, long] = [5_832_000, 185_000_000];
  const counter = { long: 0, longAt: 0, short: 0, shortAt: 0 };
  return Array.from({ length: 2 * minutes + 20 }, (_, i): Reading => {
    const at = start + i * minute - 50_000;
    const opened = (shift: number, period: number) =>
      at - ((at - origin - shift) % period);
    const window = (
      bucket: string,
      periodMs: number,
      from: number,
      used: number
    ) => ({
      bucket,
      cadence: "fixed" as const,
      kind: "quota" as const,
      limit,
      observedAt: at,
      periodMs,
      remaining: limit - used,
      reserved: 0,
      resetAt: from + periodMs + lead,
      shared: false,
      unit: "basis_points",
    });
    const [shortAt, longAt] = [opened(short, 300 * minute), opened(long, week)];
    if (shortAt !== counter.shortAt) {
      Object.assign(counter, { short: 0, shortAt });
    }
    if (longAt !== counter.longAt) {
      Object.assign(counter, { long: 0, longAt });
    }
    const into = at - shortAt;
    if (into > 20 * minute && into < 200 * minute && i % 2 === 0) {
      counter.short += 20;
      counter.long += 2;
    }
    return {
      at,
      regular: true,
      routes: [
        {
          account: "account-0",
          billing: "quota",
          connected: true,
          healthy: true,
          maxStreams: 4,
          model: "gpt-5",
          observedAt: at,
          provider: "codex",
          streams: 0,
          windows: [
            window("primary", 300 * minute, shortAt, counter.short),
            window("secondary", week, longAt, counter.long),
          ],
        },
      ],
    };
  });
};

const codexFigures = (lead: number) => {
  const evidence = evidenceFor(codexPool(lead), 5, "codex");
  return [forecastOf(evidence).required, shareOf(evidence).sparePercent];
};

test("Codex dates up to a minute late give the same plan", () => {
  const punctual = codexFigures(0);
  assert.ok((punctual[0] ?? 0) > 0);
  assert.deepEqual(codexFigures(30_000), punctual);
  assert.deepEqual(codexFigures(minute), punctual);
});
