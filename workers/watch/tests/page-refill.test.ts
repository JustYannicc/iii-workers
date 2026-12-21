import assert from "node:assert/strict";

import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import type { Reading, WindowReading } from "../src/readings.ts";
import { MINUTE, route } from "./status-data.ts";

const start = Date.UTC(2026, 0, 1);
const session = 300 * MINUTE;
const week = 7 * 24 * 60 * MINUTE;

const window = (
  at: number,
  periodMs: number,
  resetAt: number | null,
  remaining: number
): WindowReading => ({
  bucket: periodMs === session ? "five_hour" : "seven_day",
  cadence: "fixed",
  kind: "quota",
  limit: 1000,
  observedAt: at,
  periodMs,
  remaining,
  reserved: 0,
  resetAt,
  shared: false,
  unit: "tokens",
});

const poll = (history: readonly Reading[], minute: number) => {
  const now = start + minute * MINUTE + 20_000;
  return pageStatus({
    history: history.filter((r) => r.at <= now),
    now,
    incidents: [],
  });
};

const readings = (firstMinute: number, drain: boolean) => {
  const first = start + firstMinute * MINUTE;
  return Array.from({ length: 360 }, (_, i) => {
    const at = start + i * MINUTE + 15_000;
    const live = at >= first && at < first + session;
    const remaining = drain
      ? Math.max(0, 1000 - Math.round(((at - first) * 1300) / session))
      : 999;
    return {
      at,
      regular: true,
      routes: [
        {
          ...route("claude", "only", at, 0),
          windows: [
            drain
              ? window(at, week, start + week, 990)
              : window(at, week, live ? first + week : null, live ? 999 : 1000),
            window(
              at,
              session,
              live ? first + session : null,
              live ? remaining : 1000
            ),
          ],
        },
      ],
    };
  });
};

test("first use at minute three or seven gives identical replies at every poll through expiry", () => {
  const early = readings(3, true);
  const late = readings(7, true);
  for (let minute = 0; minute < 360; minute += 1) {
    const view = poll(early, minute);
    assert.equal(
      JSON.stringify(view),
      JSON.stringify(poll(late, minute)),
      String(minute)
    );
    if (minute >= 300) {
      assert.equal(view.providers[0]?.level, minute < 330 ? "exhausted" : "ok");
    }
  }
});

test("starting idle fixed windows never creates a warm-up signal", () => {
  const idle = readings(400, false);
  for (const first of [182, 197]) {
    const active = readings(first, false);
    for (let minute = 180; minute < 300; minute += 1) {
      const view = poll(active, minute);
      assert.equal(view.providers[0]?.level, "ok");
      assert.equal(JSON.stringify(view), JSON.stringify(poll(idle, minute)));
    }
  }
});

test("a full second account clears exhaustion after two closes whether idle, expired or refilled", () => {
  const refill = start + 127 * MINUTE;
  for (const state of ["idle", "expired", "refilled"]) {
    const history = Array.from({ length: 160 }, (_, i) => {
      const at = start + i * MINUTE + 15_000;
      const after = at >= refill;
      let resetAt: number | null = refill;
      if (after && state === "idle") {
        resetAt = null;
      }
      if (after && state === "refilled") {
        resetAt = refill + session;
      }
      return {
        at,
        regular: true,
        routes: [
          {
            ...route("claude", "empty", at, 0),
            windows: [window(at, session, start + session, 0)],
          },
          {
            ...route("claude", "other", at, 0),
            windows: [
              window(
                at,
                session,
                resetAt,
                after && state !== "expired" ? 1000 : 0
              ),
            ],
          },
        ],
      };
    });
    for (const minute of [125, 130, 136, 149, 150, 151]) {
      assert.equal(
        poll(history, minute).providers[0]?.level,
        minute < 150 ? "exhausted" : "ok"
      );
    }
  }
});

test("a connected account cannot become full on stale capability evidence", () => {
  for (const resetAt of [null, start]) {
    const history = [15, 30, 45].map((m) => {
      const at = start + m * MINUTE - 45_000;
      return {
        at,
        regular: true,
        routes: [
          {
            ...route("claude", "only", at, 0),
            observedAt: at - 2 * MINUTE,
            windows: [window(at, session, resetAt, 1000)],
          },
        ],
      };
    });
    assert.equal(poll(history, 45).providers[0]?.level, "unknown");
    const fresh = history.map((row) => ({
      ...row,
      routes: row.routes.map((r) => ({ ...r, observedAt: row.at })),
    }));
    assert.equal(poll(fresh, 45).providers[0]?.level, "ok");
  }
});

const expiryHistory = (expiry: number) =>
  Array.from({ length: 360 }, (_, i) => {
    const at = start + i * MINUTE + 15_000;
    return {
      at,
      regular: true,
      routes: [
        {
          ...route("claude", "only", at, 0),
          windows: [window(at, session, start + expiry * MINUTE, 0)],
        },
      ],
    };
  });

test("moving only first use or only expiry within a quarter preserves every quarter-end reply", () => {
  const early = readings(182, false);
  const late = readings(187, false);
  const expiresFirst = expiryHistory(303);
  const expiresLater = expiryHistory(307);
  for (let m = 15; m < 360; m += 15) {
    assert.equal(JSON.stringify(poll(early, m)), JSON.stringify(poll(late, m)));
    const view = poll(expiresFirst, m);
    assert.equal(JSON.stringify(view), JSON.stringify(poll(expiresLater, m)));
    if (m === 315) {
      assert.equal(view.providers[0]?.level, "exhausted");
    }
    if (m === 330) {
      assert.equal(view.providers[0]?.level, "ok");
    }
  }
});
