import assert from "node:assert/strict";

import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import type { RouteReading, WindowReading } from "../src/readings.ts";
import { MINUTE, quarter, route } from "./status-data.ts";

const start = Date.UTC(2026, 0, 1);
const hour = 60 * MINUTE;
const day = 24 * hour;
const week = 7 * day;

const window = (
  at: number,
  bucket: string,
  periodMs: number,
  remaining: number,
  offset = 0
): WindowReading => ({
  bucket,
  periodMs,
  remaining,
  resetAt: start + offset + periodMs,
  observedAt: at,
  limit: 1000,
  reserved: 0,
  unit: "tokens",
  kind: "quota",
  cadence: "fixed",
  shared: false,
});

const providerView = (routes: (at: number) => readonly RouteReading[]) => {
  const history = [1, 2].map((q) => {
    const at = start + q * quarter - 45_000;
    return { at, regular: true, routes: routes(at) };
  });
  const [view] = pageStatus({
    now: start + 2 * quarter,
    history,
    incidents: [],
  }).providers;
  assert.ok(view);
  return view;
};

test("Claude and Codex use the worse of the session and weekly windows with different resets", () => {
  for (const [provider, session, weekly] of [
    ["claude", "five_hour", "seven_day"],
    ["codex", "primary", "secondary"],
  ] as const) {
    const read = (short: number, long: number) =>
      providerView((at) => [
        {
          ...route(provider, "slot", at, 0),
          windows: [
            window(at, session, 5 * hour, short),
            window(at, weekly, week, long, -2 * day),
          ],
        },
      ]);
    assert.equal(read(1000, 1000).level, "ok");
    assert.equal(read(1000, 200).level, "tight");
    assert.equal(read(200, 1000).level, "tight");
    assert.equal(read(1000, 0).level, "exhausted");
    assert.equal(read(0, 1000).level, "exhausted");
  }
});

const staggeredView = (left: number) =>
  providerView((at) => [
    {
      ...route("claude", "empty", at, 0),
      windows: [window(at, "a", 5 * hour, 0)],
    },
    {
      ...route("claude", "fresh", at, 0),
      windows: [window(at, "b", 5 * hour, left, -hour)],
    },
    { ...route("claude", "missing", at, 0), windows: [] },
  ]);

test("the best projected account wins across staggered resets and missing evidence", () => {
  assert.equal(staggeredView(1000).level, "ok");
  assert.equal(staggeredView(200).level, "tight");
  assert.equal(staggeredView(0).level, "unknown");
  assert.equal(staggeredView(1000).nextResetAt, null);
});

const metered = (
  at: number,
  account: string,
  sharedLeft: number,
  privateLeft: number
): RouteReading => ({
  ...route("gemini-api", account, at, 0),
  billing: "metered",
  model: "gemini-3.6-flash",
  windows: ["project", account].flatMap((scope) => {
    const shared = scope === "project";
    const offset = Math.floor((at - start) / MINUTE) * MINUTE;
    return [
      {
        ...window(at, `${scope}:rpm`, MINUTE, 1000, offset),
        shared,
        timeZone: "UTC",
        unit: "requests",
        kind: "rate" as const,
      },
      {
        ...window(at, `${scope}:tpm`, MINUTE, 1000, offset),
        shared,
        timeZone: "UTC",
        kind: "rate" as const,
      },
      {
        ...window(
          at,
          `${scope}:rpd`,
          day,
          shared ? sharedLeft : privateLeft,
          -16 * hour
        ),
        shared,
        unit: "requests",
        kind: "rate" as const,
        cadence: "calendar_day" as const,
        timeZone: "America/Los_Angeles",
      },
      {
        ...window(at, `${scope}:usd`, 31 * day, 1000),
        shared,
        kind: "spend" as const,
        unit: "micros",
        cadence: "calendar_month" as const,
        timeZone: "UTC",
      },
    ];
  }),
});

const meteredView = (shared: number) =>
  providerView((at) => [
    metered(at, "one", shared, 0),
    metered(at, "two", shared, 1000),
  ]);

test("eight Gemini limits per account keep shared constraints and ignore expired minutes", () => {
  assert.equal(meteredView(1000).level, "ok");
  assert.equal(meteredView(200).level, "tight");
  assert.equal(meteredView(0).level, "exhausted");
  assert.equal(meteredView(1000).nextResetAt, start + 8 * hour);
});

test("undeclared calendars never publish a reset, even on several accounts", () => {
  const at = start + 2 * quarter;
  const daily = {
    ...window(at, "daily", day, 1000),
    timeZone: "UTC",
    cadence: "calendar_day" as const,
  };
  const monthly = {
    ...window(at, "monthly", 31 * day, 1000),
    timeZone: "UTC",
    cadence: "calendar_month" as const,
  };
  const first = { ...route("alpha", "one", at, 0), windows: [monthly] };
  const second = { ...route("alpha", "two", at, 0), windows: [daily] };
  const [view] = pageStatus({
    now: at,
    history: [{ at, regular: true, routes: [first, second] }],
    incidents: [],
  }).providers;
  assert.equal(view?.nextResetAt, null);
});

const firstRequest = start + 31 * MINUTE;
const compareSamples = (
  sample: (at: number, used: boolean) => RouteReading
) => {
  const series = (draw: boolean) => {
    const history = Array.from({ length: 61 }, (_, i) => {
      const at = start + i * MINUTE;
      return {
        at,
        regular: true,
        routes: [sample(at, draw && at >= firstRequest)],
      };
    });
    return history.map(({ at }, i) =>
      pageStatus({
        now: at,
        incidents: [],
        history: history.slice(0, i + 1),
      })
    );
  };
  const idle = series(false);
  assert.equal(JSON.stringify(series(true)), JSON.stringify(idle));
  const last = idle.at(-1)?.providers[0];
  assert.equal(last?.level, "ok");
  assert.equal(last.healthy, 1);
  return last.nextResetAt;
};

for (const [provider, session, weekly] of [
  ["claude", "five_hour", "seven_day"],
  ["codex", "primary", "secondary"],
] as const) {
  test(`${provider} first use leaves every sample unchanged below threshold`, () => {
    for (const idle of ["full", "unstarted", "weekly"]) {
      const next = compareSamples((at, used) => ({
        ...route(provider, "only", at, 0),
        windows: [session, weekly].map((bucket) => {
          const period = bucket === session ? 5 * hour : week;
          const w = window(
            at,
            bucket,
            period,
            used ? 999 : 1000,
            firstRequest - start
          );
          const active =
            idle === "full" || (idle === "weekly" && bucket === weekly);
          if (active) {
            return { ...w, resetAt: start + period };
          }
          return { ...w, resetAt: used ? w.resetAt : null };
        }),
      }));
      assert.equal(next, null);
    }
  });
}

test("Claude and Codex honor a no-reset balance without inventing its reset", () => {
  for (const [provider, bucket] of [
    ["claude", "five_hour"],
    ["codex", "primary"],
  ] as const) {
    const read = (remaining: number) =>
      providerView((at) => [
        {
          ...route(provider, "only", at, 0),
          windows: [
            { ...window(at, bucket, 5 * hour, remaining), resetAt: null },
          ],
        },
      ]);
    assert.equal(read(1000).level, "ok");
    assert.equal(read(500).level, "ok");
    assert.equal(read(0).level, "exhausted");
    assert.equal(read(1000).nextResetAt, null);
    assert.equal(read(500).nextResetAt, null);
    assert.equal(read(0).nextResetAt, null);
  }
});

const singleClaudeWindow = (name: "five_hour" | "seven_day") =>
  providerView((at) => [
    {
      ...route("claude", "only", at, 0),
      windows: [
        {
          ...window(
            at,
            "counter",
            name === "five_hour" ? 5 * hour : week,
            1000
          ),
          claudeWindow: name,
        },
      ],
    },
  ]);

test("a named weekly-only plan needs its all-model week", () => {
  assert.equal(singleClaudeWindow("seven_day").level, "ok");
  assert.equal(singleClaudeWindow("five_hour").level, "unknown");
});

test("Gemini first use leaves every sample unchanged below threshold", () => {
  const next = compareSamples((at, used) => {
    const r = metered(at, "only", 1000, 1000);
    return {
      ...r,
      windows: r.windows.map((w) =>
        used && (w.cadence !== "fixed" || at === firstRequest)
          ? { ...w, remaining: 999 }
          : w
      ),
    };
  });
  assert.equal(next, start + 8 * hour);
});

test("an exhausted account beside missing, stale or disconnected evidence cannot establish exhaustion", () => {
  for (const evidence of ["windowless", "stale", "disconnected"]) {
    const view = providerView((at) => [
      {
        ...route("codex", "empty", at, 0),
        windows: [window(at, "primary", 5 * hour, 0)],
      },
      {
        ...route("codex", "other", at, 0),
        connected: evidence !== "disconnected",
        observedAt: evidence === "stale" ? at - 2 * MINUTE : at,
        windows:
          evidence === "windowless"
            ? []
            : [window(at, "primary", 5 * hour, 1000)],
      },
    ]);
    assert.equal(view.level, "unknown");
  }
});

test("capability timestamps on disconnected and unavailable slots cannot change another account's freshness", () => {
  // Each capture is 45 seconds before its close. Age the connected
  // route across the two-minute boundary without changing its window.
  for (const age of [74_999, 75_000]) {
    const read = (delay: number) =>
      providerView((at) => [
        {
          ...route("claude", "connected", at, 0),
          observedAt: at - age,
          windows: [window(at, "five_hour", 5 * hour, 1000)],
        },
        ...[false, true].map((unavailable) => ({
          ...route("claude", unavailable ? "unreadable" : "offline", at, 0),
          connected: false,
          healthy: false,
          unavailable,
          observedAt: at - delay,
          windows: [],
        })),
      ]);
    const current = read(0);
    assert.equal(current.paid, 3);
    assert.equal(current.healthy, 1);
    assert.equal(current.level, age === 75_000 ? "unknown" : "ok");
    assert.deepEqual(read(119_999), current);
  }
});
