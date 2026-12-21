import assert from "node:assert/strict";

import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import { MINUTE, start, quarter, route } from "./status-data.ts";

const span = 30 * 86_400_000;
const sample = (at: number, used: number, limit: number) => {
  const slot = route("alpha", "slot", at, used);
  return {
    at,
    regular: true,
    routes: [
      {
        ...slot,
        windows: slot.windows.map((w) => ({
          ...w,
          limit,
          remaining: limit - used,
          periodMs: span,
          resetAt: start + span,
        })),
      },
    ],
  };
};

test("alternate-quarter draw around 48 hours cannot flip the level each quarter", () => {
  const drawn = [0, 5, 10, 15, 20, 25, 30, 35, 39, 50, 50, 59, 59, 59];
  const history = Array.from({ length: 14 * 15 }, (_, i) => {
    const q = Math.max(0, Math.floor((i - 5) / 15));
    return sample(start + i * MINUTE + 15_000, drawn[q] ?? 0, 1000);
  });
  for (const q of [8, 9, 10, 11, 12, 13]) {
    const levels = [20_000, 80_000, 140_000, 600_000].map((offset) => {
      const now = start + q * quarter + offset;
      return pageStatus({
        now,
        history: history.filter((r) => r.at <= now),
        incidents: [],
      }).providers[0]?.level;
    });
    assert.deepEqual(levels, ["ok", "ok", "ok", "ok"]);
  }
});

test("two distinct closes confirm each transition, entering at 48 hours and leaving above 60", () => {
  // Each close has drawn one unit per elapsed minute. Remaining units
  // therefore give the exact time to exhaustion in minutes.
  const minutes = [4000, 4000, 2880, 2880, 3000, 3600, 3601, 3601, 1, 1];
  const history = minutes.map((left, i) => {
    const used = (i + 1) * 15;
    return sample(start + used * MINUTE, used, used + left);
  });
  const levels = history.map(
    (row, i) =>
      pageStatus({
        now: row.at,
        history: history.slice(0, i + 1),
        incidents: [],
      }).providers[0]?.level
  );
  assert.deepEqual(levels, [
    "unknown",
    "ok",
    "ok",
    "tight",
    "tight",
    "tight",
    "tight",
    "ok",
    "ok",
    "exhausted",
  ]);
});

test("a missing close breaks confirmation even with extra captures and repeated polls", () => {
  const closes = [1, 2, 3].map((q) =>
    sample(start + q * quarter - 45_000, 10 * q, 1000)
  );
  const history = closes.map((row, i) => ({ ...row, regular: i !== 1 }));
  const end = start + 3 * quarter;
  for (const offset of [0, MINUTE, 2 * MINUTE]) {
    const now = end + offset;
    const input = {
      now,
      history: [...history, sample(now, 30, 1000)],
      incidents: [],
    };
    assert.equal(pageStatus(input).providers[0]?.level, "unknown");
  }
  assert.equal(
    pageStatus({ now: end, history: closes, incidents: [] }).providers[0]
      ?.level,
    "tight"
  );
});

for (const hours of [5, 7 * 24]) {
  test(`a ${hours}-hour window does not flap as draw alternates around its reset`, () => {
    // Fifty units per quarter would deplete the limit exactly at reset.
    // Two consecutive closes on alternating sides would flap without a margin.
    const periodMs = hours * 60 * MINUTE;
    const limit = (periodMs / quarter) * 50;
    const usedBefore = limit - 1000;
    const draw = [55, 110, 149, 199, 251, 301, 349, 399, 451, 501];
    const history = draw.map((used, i) => {
      const at = start + (i + 1) * quarter - 45_000;
      const row = sample(at, usedBefore + used, limit);
      return {
        ...row,
        routes: row.routes.map((r) => ({
          ...r,
          windows: r.windows.map((w) => ({
            ...w,
            periodMs,
            resetAt: start + 5 * 60 * MINUTE,
          })),
        })),
      };
    });
    for (const q of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const [view] = pageStatus({
        now: start + q * quarter,
        history: history.slice(0, q),
        incidents: [],
      }).providers;
      assert.equal(view?.level, "tight");
    }
  });

  test(`a ${hours}-hour window must clear the 25% recovery margin twice`, () => {
    const period = hours * 60 * MINUTE;
    const resetAt = start + 5 * 60 * MINUTE;
    // Project just before and just after reset. Two closes exactly at the
    // recovery margin still cannot clear tight. Only the last two exceed it.
    const margins = [99, 99, 101, 99, 101, 101, 125, 125, 126, 126];
    const history = margins.map((percent, i) => {
      const at = start + (i + 1) * quarter;
      const elapsed = (at - resetAt + period) / MINUTE;
      const untilReset = (resetAt - at) / MINUTE;
      const used = elapsed * 100;
      const row = sample(at, used, used + untilReset * percent);
      return {
        ...row,
        routes: row.routes.map((r) => ({
          ...r,
          windows: r.windows.map((w) => ({ ...w, periodMs: period, resetAt })),
        })),
      };
    });
    const levels = history.map(
      (row, i) =>
        pageStatus({
          now: row.at,
          history: history.slice(0, i + 1),
          incidents: [],
        }).providers[0]?.level
    );
    assert.deepEqual(levels, [
      "unknown",
      ...Array.from({ length: 8 }, () => "tight"),
      "ok",
    ]);
  });
}

test("empty balances need two consecutive closes to confirm exhaustion", () => {
  const history = [0, 0, 1000, 1000].map((used, i) =>
    sample(start + (i + 1) * quarter, used, 1000)
  );
  const levels = history.map(
    (row, i) =>
      pageStatus({
        now: row.at,
        history: history.slice(0, i + 1),
        incidents: [],
      }).providers[0]?.level
  );
  assert.deepEqual(levels, ["unknown", "ok", "ok", "exhausted"]);
});

test("confirmation starts over when the confirming closes fall outside 48 hours", () => {
  const history = Array.from({ length: 194 }, (_, i) => {
    const elapsed = (i + 1) * 15;
    const left = i < 2 ? 2800 : 3300;
    return sample(start + elapsed * MINUTE, elapsed, elapsed + left);
  });
  const view = (count: number) =>
    pageStatus({
      now: start + count * quarter,
      history: history.slice(0, count),
      incidents: [],
    });
  assert.equal(view(192).providers[0]?.level, "tight");
  assert.equal(view(194).providers[0]?.level, "ok");
  assert.deepEqual(
    view(194),
    pageStatus({
      now: start + 194 * quarter,
      history: history.slice(-192),
      incidents: [],
    })
  );
});
