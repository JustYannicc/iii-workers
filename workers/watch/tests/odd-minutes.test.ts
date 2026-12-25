// Idle accounts may not hide the pool's figures.
import assert from "node:assert/strict";

import { test } from "vitest";

import { limit, week } from "../src/claude-inventory.ts";
import { gaugeView, observation } from "../src/gauge-projection.ts";
import { gaugePlan, reuseGauges } from "../src/gauge-reuse.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import type { Reading } from "../src/readings.ts";
import { minute } from "./claude-data.ts";
import { evidenceFor, readPool } from "./session-pools.ts";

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

test.each([2, 5, 19])(
  "%i accounts with ordinary idle times show the dial every minute and size the pool",
  (accounts) => {
    const pool = { accounts, people: accounts };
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
    const { history } = readPool(pool);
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
);
