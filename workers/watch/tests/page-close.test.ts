import assert from "node:assert/strict";

import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import type { WindowReading } from "../src/readings.ts";
import { MINUTE, quarter, route, start } from "./status-data.ts";

const session = 300 * MINUTE;
const week = 7 * 24 * 60 * MINUTE;
const balance = (
  observedAt: number,
  periodMs: number,
  remaining: number,
  resetAt: number | null = start + periodMs
): WindowReading => ({
  bucket: String(periodMs),
  cadence: "fixed",
  kind: "quota",
  limit: 1000,
  observedAt,
  periodMs,
  remaining,
  reserved: 0,
  resetAt,
  shared: false,
  unit: "tokens",
});

const last = start + 3 * quarter;
const view = (
  windows: (at: number, end: number) => readonly WindowReading[],
  delay = 45_000
) =>
  pageStatus({
    now: last,
    incidents: [],
    history: [1, 2, 3].map((q) => {
      const end = start + q * quarter;
      const at = end - delay;
      return {
        at,
        regular: true,
        routes: [
          { ...route("alpha", "only", at, 0), windows: windows(at, end) },
        ],
      };
    }),
  });

test("starting full or empty cycles at second 15 or exactly at the close preserves confirmation", () => {
  for (const delay of [45_000, 0]) {
    for (const left of [1000, 0]) {
      const read = (restart: boolean) =>
        view(
          (at, end) =>
            [session, week].map((period) => {
              const prior = left === 0 ? start + period : start;
              const next = restart && end === last ? at + period : prior;
              return balance(at, period, left, next);
            }),
          delay
        );
      const baseline = read(false);
      assert.equal(
        baseline.providers[0]?.level,
        left === 0 ? "exhausted" : "ok"
      );
      assert.equal(JSON.stringify(read(true)), JSON.stringify(baseline));
    }
  }
});

test("only an empty balance is exhausted at the instant a cycle starts", () => {
  for (const remaining of [0, 1, 500, 999, 1000]) {
    const result = view(
      (at) => [balance(at, session, remaining, at + session)],
      0
    );
    assert.equal(
      result.providers[0]?.level,
      remaining === 0 ? "exhausted" : "ok"
    );
  }
});

const ages = [59_000, 59_999, 60_000, 75_000, 119_999, 120_000];

test("active, unstarted and expired windows use the same two-minute cutoff", () => {
  for (const reset of [null, start, start + session]) {
    const read = (age: number) =>
      view((_, end) => [balance(end - age, session, 1000, reset)]).providers[0]
        ?.level;
    for (const age of ages) {
      assert.equal(read(age), age < 120_000 ? "ok" : "unknown");
    }
    // An observation cannot postdate the capture that contains it.
    assert.equal(read(44_999), "unknown");
  }
});

test("starting a full window or drawing one unit below the threshold leaves every poll unchanged", () => {
  for (const age of ages) {
    const polls = (used: number | null) => {
      const history = [1, 2, 3].map((q) => {
        const end = start + q * quarter;
        const seen = end - age;
        const active = q === 3 && used !== null;
        const reset = active ? seen + session : start;
        return {
          at: end - 45_000,
          regular: true,
          routes: [
            {
              ...route("alpha", "only", seen, 0),
              windows: [
                balance(seen, session, active ? 1000 - used : 1000, reset),
              ],
            },
          ],
        };
      });
      return history.map((_, index) =>
        JSON.stringify(
          pageStatus({
            now: start + (index + 1) * quarter,
            history: history.slice(0, index + 1),
            incidents: [],
          })
        )
      );
    };
    const idle = polls(null);
    assert.deepEqual(polls(0), idle, String(age));
    assert.deepEqual(polls(1), idle, String(age));
  }
});

test("a stale or invalid constraint outranks a full sibling but not a tight or empty one", () => {
  for (const [left, expected] of [
    [1000, "unknown"],
    [200, "tight"],
    [0, "exhausted"],
  ] as const) {
    for (const fault of ["stale", "invalid"]) {
      for (const reverse of [false, true]) {
        const result = view((at, end) => {
          const short =
            fault === "stale"
              ? balance(end - 2 * MINUTE, session, 0)
              : balance(at, session, 1001);
          const long = balance(at, week, left);
          return reverse ? [long, short] : [short, long];
        });
        assert.equal(result.providers[0]?.level, expected);
      }
    }
  }
});

const midnight = Date.UTC(2026, 1, 1);
const day = 24 * 60 * MINUTE;

for (const cadence of ["calendar_day", "calendar_month"] as const) {
  const levels = (before: number, atReset: Partial<WindowReading> = {}) => {
    const history = [-2, -1, 0, 1, 2].map((i) => {
      const at = midnight + i * quarter - 45_000;
      const days = i <= 0 ? 31 : 28;
      const period = cadence === "calendar_month" ? days * day : day;
      const remaining = i <= 0 ? before : 1000;
      const resetAt = i <= 0 ? midnight : midnight + period;
      const window = {
        ...balance(at, period, remaining, resetAt),
        bucket: cadence,
        cadence,
        timeZone: "UTC",
      };
      return {
        at,
        regular: true,
        routes: [
          {
            ...route("alpha", "only", at, 0),
            windows: [i === 0 ? { ...window, ...atReset } : window],
          },
        ],
      };
    });
    return history.map(
      ({ at }, i) =>
        pageStatus({
          now: at + 45_000,
          history: history.slice(0, i + 1),
          incidents: [],
        }).providers[0]?.level
    );
  };

  test(`${cadence} preserves a full account across midnight`, () => {
    assert.deepEqual(levels(1000), ["unknown", "ok", "ok", "ok", "ok"]);
  });

  test(`${cadence} counts midnight as the first of two recovery closes`, () => {
    assert.deepEqual(levels(0), [
      "unknown",
      "exhausted",
      "exhausted",
      "ok",
      "ok",
    ]);
  });

  test(`${cadence} needs fresh evidence and a valid boundary to refill`, () => {
    for (const invalid of [
      { observedAt: midnight - 2 * MINUTE },
      { resetAt: midnight - MINUTE },
      { resetAt: midnight - 31 * day },
      { timeZone: "Europe/Paris" },
    ]) {
      assert.deepEqual(levels(1000, invalid), [
        "unknown",
        "ok",
        "unknown",
        "unknown",
        "ok",
      ]);
    }
  });
}
