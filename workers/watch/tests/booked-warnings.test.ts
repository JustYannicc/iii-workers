// The hourly rate and the dial’s speed where requests are booked.
import assert from "node:assert/strict";

import { test } from "vitest";

import { gaugeSpeed, liveReach } from "../src/gauge-speed.ts";
import type { Reading } from "../src/readings.ts";
import { estimateBurn, forecast } from "../src/runway.ts";
import { bookedPool } from "./booked-pools.ts";
import type { BookedPool } from "./booked-pools.ts";
import { minute, route, sample, start } from "./claude-data.ts";

const hour = 60 * minute;
const day = 24 * hour;

const pool: BookedPool = {
  accounts: 4,
  booked: 0,
  busy: 0.5,
  provider: "codex",
  real: 20,
  weekEnds: 11 * hour + 2000,
  weekOnly: true,
  weeks: 1,
};
const liveAt = (rows: readonly Reading[], end: number) =>
  rows.filter((row) => row.at <= end && row.at >= end - 62 * minute);
const moments = Array.from({ length: 5 * 36 }, (_, i) => {
  const [days, quarter] = [Math.floor(i / 36), i % 36];
  return start + (days + 1) * day + (9 * 4 + quarter) * 15 * minute + 1000;
});

test("the hourly rate is that of the provider’s readings, and no booking warns", () => {
  const seen = [0, 30].map((booked) => {
    const rows = bookedPool({ ...pool, booked });
    return moments.map((end) => {
      const live = liveAt(rows, end);
      const { byUnit, learning } = estimateBurn("codex", live, end);
      assert.equal(learning, false);
      return {
        rate: byUnit.basis_points?.perMinute ?? 0,
        state: forecast("codex", live, end).state,
      };
    });
  });
  const [alone = [], booked = []] = seen;
  const mean = (list: typeof alone) =>
    list.reduce((sum, { rate }) => sum + rate, 0) / list.length;
  const share = mean(booked) / mean(alone);
  assert.ok(share > 0.9 && share < 1.25, `${share}`);
  const low = (list: typeof alone) =>
    list.filter((row) => row.state === "low").length;
  // Measured a few minutes apart, a rate near the edge can fall either way.
  assert.ok(low(booked) <= low(alone) + moments.length / 20);
});

// One account that loses `drop` in each of the last minutes.
const rush = (drop: number, minutes: number, booked: number) => {
  const rows = bookedPool({ ...pool, accounts: 1, busy: 0, booked: 0 });
  const end = start + 2 * day + 12 * hour + 1000;
  return liveAt(rows, end).map((row) => {
    const late = Math.max(0, minutes - Math.round((end - row.at) / minute));
    const earlier = Math.round((end - row.at) / minute) === 30 ? booked : 0;
    return {
      at: row.at,
      regular: true,
      routes: row.routes.map((r) => ({
        ...r,
        windows: r.windows.map((w) => ({
          ...w,
          remaining: 2000 - late * drop - earlier,
        })),
      })),
    };
  });
};

test("a rush in the newest minutes warns before they are confirmed", () => {
  for (const booked of [0, 100]) {
    const rows = rush(300, 5, booked);
    const end = rows.at(-1)?.at ?? 0;
    const { exhaustionAt, state } = forecast("codex", rows, end);
    assert.equal(state, "low", `${booked}`);
    assert.ok(exhaustionAt !== null && exhaustionAt < end + hour);
  }
});

test("the newest minutes still have to be complete", () => {
  const rows = rush(0, 0, 100);
  const end = rows.at(-1)?.at ?? 0;
  assert.equal(estimateBurn("codex", rows, end).learning, false);
  const missing = rows.filter((row) => row.at !== end - 3 * minute);
  assert.equal(estimateBurn("codex", missing, end).learning, true);
  const other = rows.map((row) =>
    row.at > end - 3 * minute
      ? {
          ...row,
          routes: row.routes.map((r) => ({
            ...r,
            windows: r.windows.map((w) => ({
              ...w,
              resetAt: (w.resetAt ?? 0) + hour,
            })),
          })),
        }
      : row
  );
  assert.equal(estimateBurn("codex", other, end).learning, true);
});

const codexRow = (row: Reading | undefined) => {
  const [own] = row?.routes ?? [];
  assert.ok(own);
  return own;
};

test("the first bookings after a quiet hour open no incident", () => {
  const quiet = bookedPool({ ...pool, accounts: 8, busy: 0 });
  const end = start + 2 * day + 12 * hour + 1000;
  // Four accounts book one percent. In the next minute that is back, and the
  // other four book as much or more. Two warnings in a row open an incident.
  for (const second of [100, 200]) {
    const lows = [1, 0].map((later) => {
      const live = liveAt(quiet, end - later * minute).map((row) => ({
        ...row,
        routes: row.routes.map((r, i) => {
          const [at, booked] = i < 4 ? [end - minute, 100] : [end, second];
          return {
            ...r,
            windows: r.windows.map((w) => ({
              ...w,
              remaining: 200 - (row.at === at ? booked : 0),
            })),
          };
        }),
      }));
      return forecast("codex", live, end - later * minute).state === "low";
    });
    assert.deepEqual(lows, [true, false], `${second}`);
  }
});

test("a booking changes nothing for another provider or a paid limit", () => {
  const rows = rush(300, 5, 0);
  const end = rows.at(-1)?.at ?? 0;
  const own = codexRow(rows[0]);
  // The other provider books a percent half an hour ago and gets it back.
  const beside = (billing: "metered" | "quota", booked: number) =>
    rows.map((row) => ({
      ...row,
      routes: [
        ...row.routes.map((r) => ({
          ...r,
          billing,
          provider: "other",
          windows: r.windows.map((w) => ({
            ...w,
            ...(billing === "metered" && {
              kind: "spend" as const,
              shared: true,
              unit: "micros",
            }),
          })),
        })),
        {
          ...own,
          observedAt: codexRow(row).observedAt,
          windows: own.windows.map((w) => ({
            ...w,
            bucket: "elsewhere",
            observedAt: codexRow(row).observedAt,
            remaining: 9000 - (row.at === end - 30 * minute ? booked : 0),
          })),
        },
      ],
    }));
  for (const billing of ["metered", "quota"] as const) {
    const [alone, booked] = [0, 100].map((amount) =>
      forecast("other", beside(billing, amount), end)
    );
    assert.equal(alone?.state, "low", billing);
    assert.deepEqual(booked, alone);
  }
});

test("bookings neither hide the dial’s speed nor make a usual hour look fast", () => {
  const roster = {
    intervals: [{ enrolled: 4, from: start - minute, team: "t", to: null }],
    since: start - minute,
  };
  // Every minute costs the same, and four times as much at the end.
  const end = start + 25 * day + 12 * hour + 1000;
  const line = (at: number, fast: boolean, booked: number) => {
    const i = Math.round((end - at) / minute);
    const used = 3000 - i * 20 + (fast && i < 12 ? (12 - i) * 60 : 0);
    return used + (i % 2) * booked;
  };
  const [first] = bookedPool({ ...pool, accounts: 1, busy: 0 });
  assert.ok(first);
  const history = (fast: boolean, booked: number) =>
    [3, 2, 1, 0].flatMap((weeks) =>
      Array.from({ length: weeks > 0 ? 32 : 13 }, (_, n) => {
        const at = end - weeks * 7 * day - ((weeks > 0 ? 30 : 12) - n) * minute;
        const used = line(at + weeks * 7 * day, fast && weeks === 0, booked);
        return {
          at,
          regular: true,
          routes: first.routes.map((r) => ({
            ...r,
            observedAt: at - 26_000,
            windows: r.windows.map((w) => ({
              ...w,
              observedAt: at - 26_000,
              remaining: 10_000 - used,
              resetAt: at + day - ((at - start) % day),
            })),
          })),
        };
      })
    );
  const speed = (rows: readonly Reading[]) =>
    gaugeSpeed(rows, roster, "UTC")?.("codex");
  const missing = (rows: readonly Reading[], minutes: number) =>
    rows.filter((row) => row.at !== end - minutes * minute);
  for (const booked of [0, 15, 100]) {
    assert.equal(speed(history(false, booked)), undefined, `usual, ${booked}`);
    const fast = speed(history(true, booked)) ?? 0;
    assert.ok(fast === 3 || fast === 4, `fast, ${booked}: ${fast}`);
    // Nothing further back than a refresh loads changes the answer.
    const loaded = history(true, booked).filter(
      (row) => row.at < end - day || row.at >= end + 119_000 - liveReach
    );
    assert.equal(speed(loaded), fast || undefined);
  }
  // Without the minutes before, nobody knows what the newest ones booked.
  assert.equal(speed(missing(history(true, 0), 8)), 4);
  assert.equal(speed(missing(history(true, 100), 8)), undefined);
  assert.equal(speed(missing(history(false, 100), 8)), undefined);
});

test("a limit that ends between an old answer and its capture costs no hour of the rate", () => {
  // Three accounts, answers 70 seconds old. The five hours of the first one end
  // five seconds before a capture. That minute and the next lack its balance, and
  // the last one before them is 130 seconds old by then.
  const lacks = 90;
  const ends = start + lacks * minute - 5000;
  const rows = Array.from({ length: lacks + 40 }, (_, i) => {
    const at = start + i * minute;
    const seen = at - 70_000;
    return sample(
      at,
      ["a", "b", "c"].map((account) => {
        const over = account === "a" && seen >= ends;
        const own = route(
          seen,
          [over ? 0 : 3000 + i, 1000 + i],
          account,
          "one"
        );
        if (account !== "a") {
          return own;
        }
        const dated = own.windows.map((w, n) =>
          n === 0 ? { ...w, resetAt: over ? null : ends } : w
        );
        return seen < ends && at >= ends
          ? { ...own, healthy: false, unavailable: true as const, windows: [] }
          : { ...own, windows: dated };
      })
    );
  });
  assert.deepEqual(
    rows.flatMap((row, i) =>
      row.routes.some((r) => r.windows.length === 0) ? [i] : []
    ),
    [lacks, lacks + 1]
  );
  for (const later of [2, 3, 5, 10, 30]) {
    const end = rows[lacks + later]?.at ?? 0;
    const { state } = forecast("claude", liveAt(rows, end), end);
    assert.equal(state, "healthy", `${later} minutes later`);
  }
});
