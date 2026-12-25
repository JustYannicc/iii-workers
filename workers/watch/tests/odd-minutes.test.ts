// Idle accounts and sessions dated moments late. Neither may hide the pool's
// figures.
import assert from "node:assert/strict";

import { test } from "vitest";

import { limit, week } from "../src/claude-inventory.ts";
import { gaugeView, observation } from "../src/gauge-projection.ts";
import { gaugePlan, reuseGauges } from "../src/gauge-reuse.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { minute, start } from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";
import type { Pool } from "./session-pools.ts";

const minutes = week / minute;

const gaugeOf = (evidence: Evidence) => {
  const [row] = gaugeView(prepareCapacity(evidence, [], true)).providers;
  assert.ok(row);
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
    const pool = { accounts, late: roundUp, people: accounts };
    const { history, burn } = readPool(pool);
    const idle = history.filter((row) =>
      row.routes.some((r) => r.windows[0]?.resetAt === null)
    );
    assert.ok(idle.length > history.length / 10);
    assert.ok(
      history.every((row) => shows(row) && shows(row, row.at + 59_999))
    );
    const evidence = evidenceFor(history, accounts);
    assert.equal(shareOf(evidence).state, "ready");
    const { quality, required } = forecastOf(evidence);
    assert.equal(quality, "ready");
    // No plan can serve the heaviest week with less than its own total.
    const least = Math.max(...burn.slice(0, 4)) / (limit * 0.8);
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
