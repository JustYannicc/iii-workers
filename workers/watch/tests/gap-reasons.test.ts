import assert from "node:assert/strict";

import { Effect } from "effect";
import { missingMinutes, missingNow } from "health-contract/forecast-view";
import { forGaugeReader } from "health-contract/gauges";
import { test } from "vitest";

import { published } from "../src/capacity-forecast.ts";
import { recapture } from "../src/capture-format.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity, refusedWork } from "../src/projection.ts";
import { paidUsage } from "../src/readings.ts";
import type { RouteReading } from "../src/readings.ts";
import { bookedPool } from "./booked-pools.ts";
import { minute, start } from "./claude-data.ts";
import { evidenceFor } from "./session-pools.ts";

const day = 1440 * minute;
const quarter = 15 * minute;
const restore = "Restore disconnected accounts before sizing more capacity";

// Three accounts, four full weeks and half an hour of the fifth.
const whole = evidenceFor(
  bookedPool({
    accounts: 3,
    booked: 0,
    busy: 0.5,
    provider: "claude",
    real: 40,
    weeks: 4,
  }),
  6,
  "claude",
  "slot-2"
);
const inThirdWeek = start + 16 * day + 10 * 60 * minute;

// The minutes stay packed, as a capture stores them. The planner reads no others.
const changed = (
  input: Evidence,
  from: number,
  to: number,
  change: (route: RouteReading) => RouteReading
): Evidence => {
  const cache: LayoutCache = new Map();
  return {
    ...input,
    history: input.history.map((row) =>
      row.at >= from && row.at < to
        ? recapture(
            row,
            row.routes.map((r) => (r.account === "slot-0" ? change(r) : r)),
            cache
          )
        : row
    ),
  };
};
const edited = (
  input: Evidence,
  from: number,
  to: number,
  change: Partial<RouteReading>
) =>
  changed(input, from, to, (r) => ({
    ...r,
    healthy: false,
    windows: [],
    ...change,
  }));
const signedOut = { connected: false };
const notRead = { unavailable: true };

const without = (input: Evidence, from: number, to: number): Evidence => ({
  ...input,
  history: input.history.filter((row) => row.at < from || row.at >= to),
});
const refused = (input: Evidence, bucket: number): Evidence => ({
  ...input,
  counters: input.counters.map((row) =>
    row.bucket === bucket ? { ...row, blocked: 1, provider: "claude" } : row
  ),
});

const read = (input: Evidence, gaps = true) => {
  const { request, verify } = prepareCapacity(input, [], false, true);
  const projection = projectCapacity(request, verify, "exhausted");
  const page = Effect.runSync(published(projection, true, true, true, gaps));
  const gauges = gaugeView(prepareCapacity(input, [], true));
  const [dial] = forGaugeReader(gauges, {
    accounts: true,
    apart: true,
    bounds: true,
    ...(gaps && { gaps: true as const }),
  }).providers;
  return {
    dial,
    planned: projection.stages[0]?.providers[0],
    row: page.stages[0]?.providers[0],
  };
};

const bucket = Math.floor(inThirdWeek / quarter) * quarter;
const gaps = {
  "a missing quarter in the ledger": {
    ...whole,
    counters: whole.counters.filter((row) => row.bucket !== bucket),
  },
  "a restart": without(whole, inThirdWeek, inThirdWeek + 40 * minute),
  "an account that could not be read": edited(
    whole,
    inThirdWeek,
    inThirdWeek + 5 * minute,
    notRead
  ),
  "an account that was signed out and is back": edited(
    whole,
    inThirdWeek,
    inThirdWeek + 5 * minute,
    signedOut
  ),
};

for (const [what, input] of Object.entries(gaps)) {
  test(`${what} is told as missing minutes, not as refused work`, () => {
    const now = read(input);
    assert.equal(now.row?.reason, missingMinutes);
    assert.ok(now.dial && "sparePercent" in now.dial);
    assert.equal(now.dial.upperBound, true);
    assert.equal(now.dial.gap, true);
    // The planner's own reason stays, and with it every warning.
    assert.equal(now.planned?.reason, refusedWork);
    // Whoever doesn't know the words gets what it got before.
    const before = read(input, false);
    assert.deepEqual(before.row, { ...now.row, reason: refusedWork });
    const { gap: _gap, ...known } = now.dial;
    assert.deepEqual(before.dial, known);
  });
}

test("refused work beside a gap stays refused work", () => {
  const { dial, row } = read(refused(gaps["a restart"], start + day));
  assert.equal(row?.reason, refusedWork);
  assert.ok(dial && "sparePercent" in dial);
  assert.equal(dial.gap, undefined);
});

test("two gaps that leave no two weeks in a row are told as missing minutes", () => {
  const first = without(whole, start + 9 * day, start + 9 * day + 40 * minute);
  const { row } = read(
    without(first, start + 23 * day, start + 23 * day + 40 * minute)
  );
  assert.equal(row?.reason, missingMinutes);
  assert.equal(row.minimumAccounts, undefined);
});

test("a pool with one week of history still waits for the second", () => {
  const { row } = read({
    ...whole,
    history: whole.history.filter((r) => r.at >= start + 20 * day),
  });
  assert.equal(
    row?.reason,
    "Fewer than two complete comparable periods are available"
  );
});

test("a week before enrolment was known is no missing minute", () => {
  const { row } = read({
    ...whole,
    roster: { ...whole.roster, since: start + 20 * day },
  });
  assert.notEqual(row?.reason, missingMinutes);
});

test("while an account is signed out both say so", () => {
  const out = edited(whole, whole.now - 10 * minute, Infinity, signedOut);
  const now = read(out);
  assert.equal(now.row?.reason, restore);
  assert.equal(now.row.quality, "review");
  assert.equal(now.row.required, null);
  assert.deepEqual([now.row.healthy, now.row.paid], [2, 3]);
  assert.deepEqual(now.dial, {
    accounts: { measured: 2, disconnected: 1, unknown: 0 },
    observedAt: whole.now,
    provider: "claude",
    state: "unavailable",
  });
  // An older page refuses a count it doesn't know.
  assert.deepEqual(read(out, false).dial, {
    observedAt: null,
    provider: "claude",
    state: "unavailable",
  });
});

const besideApart = (page: Parameters<typeof forGaugeReader>[1]) =>
  forGaugeReader(
    {
      providers: [
        {
          accounts: { measured: 2, disconnected: 1, unknown: 0 },
          apart: 1,
          observedAt: 1000,
          provider: "claude",
          state: "unavailable",
        },
      ],
    },
    page
  ).providers;

test("beside an account kept apart, an older page gets the signed-out row it always got", () => {
  const known = {
    observedAt: null,
    provider: "claude",
    state: "unavailable",
  };
  assert.deepEqual(besideApart({ apart: true }), [{ ...known, apart: 1 }]);
  assert.deepEqual(besideApart({}), [known]);
});

test("an account left out for paid use is not signed out", () => {
  const { dial, row } = read(
    edited(whole, whole.now - 10 * minute, Infinity, {
      connected: false,
      hold: { kind: paidUsage },
    })
  );
  assert.notEqual(row?.reason, restore);
  assert.ok(
    dial?.state !== "unavailable" || dial.accounts?.disconnected === undefined
  );
});

test("a pool whose newest reading is too old is stale, whoever is signed out", () => {
  const out = edited(whole, whole.now - 10 * minute, Infinity, signedOut);
  const { row } = read({ ...out, now: out.now + 5 * minute });
  assert.equal(row?.reason, "Quota readings are stale");
});

test("an account that was unread before and is signed out now still has to be restored", () => {
  const before = edited(whole, inThirdWeek, inThirdWeek + 5 * minute, notRead);
  const now = edited(before, whole.now - 10 * minute, Infinity, signedOut);
  for (const asked of [true, false]) {
    const { planned, row } = read(now, asked);
    assert.equal(planned?.reason, refusedWork);
    assert.equal(row?.reason, restore);
    assert.equal(row.quality, "review");
  }
});

test("a restart at the very end of a week is told as missing minutes", () => {
  const end = start + 21 * day;
  // Two minutes between two readings, and both weeks look complete.
  const restarted = without(whole, end, end + minute);
  assert.equal(read(restarted).row?.reason, missingMinutes);
  const two = {
    ...restarted,
    history: restarted.history.filter((r) => r.at >= start + 13 * day),
  };
  assert.equal(read(two).row?.reason, missingMinutes);
});

test("a date that is missing when a week closes is no missing minute", () => {
  const close = start + 21 * day;
  const { planned, row } = read(
    changed(whole, close - 30 * minute, close, (route) => ({
      ...route,
      windows: route.windows.map((w) => ({
        ...w,
        remaining: Math.min(w.remaining, 9000),
        resetAt: null,
      })),
    }))
  );
  // It leaves a bound all the same.
  assert.equal(planned?.reason, refusedWork);
  assert.notEqual(row?.quality, "ready");
  assert.notEqual(row?.reason, missingMinutes);
});

// A second team that is known only from the second week on.
const joined = {
  ...whole,
  roster: {
    ...whole.roster,
    intervals: [
      ...whole.roster.intervals,
      { enrolled: 2, from: start + 9 * day, team: "second", to: null },
    ],
  },
};

test("a team that joined is no missing minute", () => {
  assert.notEqual(read(joined).row?.reason, missingMinutes);
});

test("refused work counts in a week without full enrolment too", () => {
  const gap = without(joined, start + 23 * day, start + 23 * day + 40 * minute);
  const { row } = read(refused(gap, start + 2 * day));
  assert.notEqual(row?.reason, missingMinutes);
});

test("a pool with one closed week needs the second, whatever is missing", () => {
  const young = {
    ...whole,
    history: whole.history.filter((r) => r.at >= start + 20 * day),
  };
  const { row } = read(
    without(young, start + 23 * day, start + 23 * day + 40 * minute)
  );
  assert.equal(
    row?.reason,
    "Fewer than two complete comparable periods are available"
  );
});

test("after a gap, only an account that is really unread is told as such", () => {
  const gap = without(whole, inThirdWeek, inThirdWeek + 40 * minute);
  const waits = read(
    changed(gap, whole.now, Infinity, (r) => ({ ...r, healthy: false }))
  );
  assert.deepEqual([waits.row?.healthy, waits.row?.paid], [2, 3]);
  assert.equal(waits.row?.reason, missingMinutes);
  const unread = edited(gap, whole.now - 3 * minute, Infinity, notRead);
  const now = read(unread);
  assert.equal(now.row?.reason, missingNow);
  assert.ok(now.dial && "sparePercent" in now.dial);
  assert.equal(now.dial.gap, true);
  assert.equal(read(unread, false).row?.reason, refusedWork);
});
