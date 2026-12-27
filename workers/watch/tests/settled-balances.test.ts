// Bookings that a later reading takes back again. None of them may cost the
// pool its figures, and nothing that a booking does not explain may pass.
import assert from "node:assert/strict";

import { test } from "vitest";

import { replayPosition, withPosition } from "../src/reading-order.ts";
import type { Reading } from "../src/readings.ts";
import { settleBalances } from "../src/settled-balances.ts";
import { bookedPool, capturedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, route, start } from "./claude-data.ts";

const hour = 60 * minute;

const balances = (rows: readonly Reading[]) =>
  rows.map((row) =>
    row.routes.map((r) => [
      r.model,
      r.windows.map((w) => [w.remaining, w.reserved]),
    ])
  );

test.each(["claude", "codex"] as const)(
  "a made-up %s pool holds what the real capture stores",
  async (provider) => {
    const pool: BookedPool = {
      accounts: 2,
      booked: 30,
      busy: 2,
      models: 3,
      provider,
      real: 20,
      running: 2,
      weeks: 1,
    };
    // Until the working day has begun and a session has ended.
    const count = 10 * 60;
    const stored = await capturedPool(pool, count);
    const made = bookedPool(pool).slice(0, count);
    assert.deepEqual(balances(stored), balances(made));
    assert.deepEqual(
      stored.map((row) => [row.at, row.routes.map((r) => r.streams)]),
      made.map((row) => [row.at, row.routes.map((r) => r.streams)])
    );
  }
);

// One Claude account, its session or its week given minute by minute.
const readingsOf = (
  left: readonly number[],
  dated: (index: number) => boolean = () => true,
  origin = start
): readonly Reading[] =>
  left.map((remaining, index) => {
    const at = start + index * minute;
    const [own] = [route(at, [10_000 - remaining, 0], "a", "opus", origin)];
    return {
      at,
      regular: true,
      routes: [
        {
          ...own,
          windows: own.windows.map((w, i) =>
            i === 0 && !dated(index) ? { ...w, resetAt: null } : w
          ),
        },
      ],
    };
  });
const sessionLeft = (rows: readonly Reading[]) =>
  rows.map((row) => row.routes[0]?.windows[0]?.remaining);
const settled = (rows: readonly Reading[]) =>
  sessionLeft(settleBalances(rows).rows);

test("what a booking took too much is back in the readings before it", () => {
  const { lifted, rows } = settleBalances(
    readingsOf([9000, 8700, 8900, 8900, 8800])
  );
  assert.deepEqual(sessionLeft(rows), [9000, 8900, 8900, 8900, 8800]);
  assert.deepEqual([...lifted], [["claude", 0.02]]);
  // Nothing later confirms the last one, so it stays.
  assert.deepEqual(settled(readingsOf([9000, 8900, 8400])), [9000, 8900, 8400]);
});

test("a booking of more than a quarter of the limit comes back too", () => {
  assert.deepEqual(settled(readingsOf([9000, 6300, 8900])), [9000, 8900, 8900]);
});

const held = (count: number, left: number) =>
  Array.from({ length: count }, () => left);

test("a limit that rises above what was left before keeps its rise", () => {
  // Refilled before its date, or read from another subscription.
  for (const after of [6000, 9000, 10_000]) {
    const rows = settled(readingsOf([...held(40, 3000), ...held(5, after)]));
    assert.deepEqual(rows, [...held(40, 3000), ...held(5, after)]);
  }
  // Also when bookings hide some of what was left.
  const busy = Array.from({ length: 40 }, (_, i) => 3000 - (i % 3) * 200);
  assert.equal(settled(readingsOf([...busy, 9000]))[39], busy[39]);
});

test("several refills in one period do not add up to unused", () => {
  const rows = [10_000, 8000, 10_000, 8000, 10_000].flatMap((left) =>
    held(35, left)
  );
  assert.deepEqual(settled(readingsOf(rows)), rows);
});

test("an early refill right after fast use does not make that use unseen", () => {
  // 90% in 20 minutes, in the first half hour of its period too.
  for (const idle of [0, 40]) {
    const used = [
      ...held(idle, 10_000),
      ...Array.from({ length: 21 }, (_, i) => 10_000 - 450 * i),
      ...held(2, 1000),
    ];
    const rows = [...used, ...held(3, 10_000)];
    assert.deepEqual(settled(readingsOf(rows)), rows);
  }
});

test("another period is never the same limit", () => {
  const rows = readingsOf([9000, 8000]);
  const next = readingsOf([10_000], () => true, start + 2 * hour);
  const [later] = next;
  assert.ok(later);
  const moved = { ...later, at: start + 2 * minute };
  assert.deepEqual(settled([...rows, moved]), [9000, 8000, 10_000]);
});

test("use without a date stays, a booking just before the first use goes", () => {
  // Half the limit was used when a new period began: a refill nobody saw.
  const real = readingsOf(
    [10_000, 5000, 5000, 9900],
    (index) => index === 3,
    start + 2.5 * minute
  );
  assert.deepEqual(settled(real), [10_000, 5000, 5000, 9900]);
  const booked = readingsOf(
    [10_000, 9700, 9900],
    (index) => index === 2,
    start + 1.5 * minute
  );
  assert.deepEqual(settled(booked), [10_000, 10_000, 9900]);
});

test("bookings before the first use leave no rise, however many or large", () => {
  const one = readingsOf(
    [10_000, 9970, 9970, 9900],
    (index) => index === 3,
    start + 2.5 * minute
  );
  assert.deepEqual(settled(one), [10_000, 10_000, 10_000, 9900]);
  const many = readingsOf(
    [10_000, 8700, 9600],
    (index) => index === 2,
    start + 1.5 * minute
  );
  assert.deepEqual(settled(many), [10_000, 10_000, 9600]);
});

test("without a date only the next minutes are known to go on", () => {
  const [before] = readingsOf([9000], () => false);
  const [after] = readingsOf([10_000], () => false);
  assert.ok(before && after);
  const [own] = after.routes;
  assert.ok(own);
  const at = start + 7 * 24 * hour;
  const windows = own.windows.map((w) => ({ ...w, observedAt: at }));
  const later = { ...after, at, routes: [{ ...own, observedAt: at, windows }] };
  assert.equal(settled([before, later])[0], 9000);
});

test("a limit that two models share is settled once, in its order", () => {
  const rows = readingsOf([9000, 8700, 8900]).map((row) => ({
    ...row,
    routes: ["opus", "sonnet"].flatMap((model, rank) =>
      row.routes.map((r) => withPosition({ ...r, model }, rank))
    ),
  }));
  for (const row of settleBalances(rows).rows.slice(1)) {
    assert.deepEqual(
      row.routes.map((r) => [replayPosition(r), r.windows[0]?.remaining]),
      [
        [0, 8900],
        [1, 8900],
      ]
    );
  }
});

test("a paid limit keeps what was booked", () => {
  const rows = readingsOf([9000, 8700, 8900]).map((row) => ({
    ...row,
    routes: row.routes.map((r) => ({ ...r, billing: "metered" as const })),
  }));
  assert.deepEqual(settled(rows), [9000, 8700, 8900]);
});
