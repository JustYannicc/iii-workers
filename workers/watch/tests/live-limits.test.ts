import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { currentLimits, LiveLimitsView } from "health-contract/live-limits";
import { call, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { liveLimits } from "../src/contracts.ts";
import { limitsLive } from "../src/live-limits-source.ts";
import { limitReport } from "../src/live-limits-view.ts";
import { minute, route, sample, start } from "./claude-data.ts";
import type { Route } from "./claude-data.ts";

const live = (routes: readonly Route[], now = start) => {
  const closing = sample(start, routes);
  return limitReport({
    closing,
    latest: closing,
    close: start,
    now,
    since: 0,
    reserve: 0.29,
  });
};

const percent = (
  row: { cadence: "live"; percent: number } | { cadence: "quarter" }
) => {
  assert.ok(row.cadence === "live");
  return row.percent;
};

test("each subscription counts once, even when depleted, with only the first reset visible", () => {
  const a = route(start, [0, 2000, 5000, 1500, 0, 0], "private-a");
  const b = route(start, [10_000, 4567], "private-b");
  const earlier = {
    ...b,
    windows: b.windows.map((w) => ({ ...w, resetAt: start + 150_000 })),
  };
  const absent: Route = {
    ...b,
    account: "unknown",
    healthy: false,
    windows: [],
    unavailable: true,
  };
  const rows = [
    a,
    { ...a, model: "second" },
    earlier,
    absent,
    {
      ...b,
      connected: false,
      healthy: false,
      windows: [],
      account: "disabled",
      hold: { kind: "admin_disconnected" },
    },
  ];
  const report = live(rows);
  assert.ok(Schema.is(LiveLimitsView)(report));
  assert.equal(report.reservePercent, 29);
  assert.deepEqual(report, live(rows.toReversed()));
  assert.deepEqual(report.rows[0], {
    provider: "claude",
    name: "Session",
    measured: 2,
    without: 0,
    total: 3,
    percent: 50,
    cadence: "live",
    observedAt: start,
    validUntil: start + 2 * minute,
    nextReset: start + 2 * minute,
    resetTogether: false,
  });
  assert.deepEqual(
    report.rows.map((r) => [r.name, percent(r), r.measured]),
    [
      ["Session", 50, 2],
      ["Weekly", 67.17, 2],
      ["Opus", 50, 1],
      ["Sonnet", 85, 1],
    ]
  );
  assert.doesNotMatch(
    JSON.stringify(report),
    /private|account|bucket|unknown|model|remaining|Fable/u
  );
});

test("only a genuinely empty or full live pool reaches the ends of the scale", () => {
  const rows = live([
    route(start, [9999, 1], "one"),
    route(start, [10_000, 0], "two"),
    route(start, [10_000, 0], "three"),
  ]);
  assert.deepEqual(
    rows?.rows.map((r) => percent(r)),
    [0.01, 99.99]
  );
  const ends = live([route(start, [10_000, 0])]);
  assert.deepEqual(
    ends?.rows.map((r) => percent(r)),
    [0, 100]
  );
});

test("two keys sharing a counter add no balance, conflicting copies cannot supply a pooled figure", () => {
  const a = route(start, [8800, 3000]);
  const shared = {
    ...a,
    windows: a.windows.map((w) => ({ ...w, shared: true })),
  };
  const copy = { ...shared, account: "second" };
  const other = route(start, [0, 1000], "third");
  const report = live([shared, copy, other]);
  assert.deepEqual(
    report?.rows.map((r) => [r.total, r.measured, percent(r)]),
    [
      [2, 2, 56],
      [2, 2, 80],
    ]
  );
  const changed = {
    ...copy,
    windows: copy.windows.map((w) => ({ ...w, remaining: 123 })),
  };
  assert.deepEqual(live([shared, changed])?.rows, []);
  assert.deepEqual(
    live([shared, { ...changed, account: "a", model: "other" }])?.rows,
    []
  );
  assert.deepEqual(live([a, copy])?.rows, []);
});

test("Codex duration identifies supported rows and the reserve never reduces the reading", () => {
  const a = route(start, [5600, 7500, 4300]);
  const windows = a.windows.map(({ claudeWindow: _name, ...w }, i) => ({
    ...w,
    periodMs: i === 2 ? 60 * minute : w.periodMs,
    resetAt: start + 15 * minute,
    reserved: 125,
  }));
  const codex = { ...a, provider: "codex", windows };
  const report = live([codex, { ...a, provider: "other" }]);
  assert.deepEqual(
    report?.rows.map((r) => [r.name, percent(r)]),
    [
      ["Session", 44],
      ["Weekly", 25],
    ]
  );
  assert.ok(report?.rows.every((r) => r.cadence === "live" && r.resetTogether));
  assert.deepEqual(
    live([{ ...codex, windows: windows.map((w) => ({ ...w, limit: 100 })) }])
      ?.rows,
    []
  );
});

test("a reset retires the entire pooled row and a stale observation retires the live report", () => {
  const a = route(start, [1000, 3000]);
  const recent = {
    ...a,
    windows: a.windows.map((w, i) =>
      i ? w : { ...w, resetAt: start + minute }
    ),
  };
  const report = live([recent, route(start, [9999, 5000], "b")]);
  assert.ok(report);
  assert.equal(currentLimits(report, start + minute - 1)?.rows.length, 2);
  assert.deepEqual(
    currentLimits(report, start + minute)?.rows.map((r) => r.name),
    ["Weekly"]
  );
  assert.equal(currentLimits(report, start + 2 * minute), undefined);
  assert.equal(currentLimits(report, start - 1), undefined);
  const old = route(start - minute, [0, 0], "old", "other", start - minute);
  const first = live([old, a], start + minute - 1)?.rows[0];
  assert.ok(first?.cadence === "live");
  assert.equal(first.validUntil, start + minute);
  assert.deepEqual(live([old, a], start + minute)?.rows, []);
  assert.equal(live([a], start - 1), undefined);
  for (const invalid of [{ unavailable: true }, { regular: false }]) {
    assert.equal(
      limitReport({
        closing: { ...sample(start, [a]), ...invalid },
        latest: undefined,
        close: start,
        now: start,
        since: undefined,
        reserve: 0.2,
      }),
      undefined
    );
  }
});

test.each(["gateway", "browser:console", "mcp-apps", "other"])(
  "only Gateway can read balances as %s",
  async (worker) => {
    const events: WideEvent[] = [];
    let reads = 0;
    const read = Effect.sync(() => {
      reads += 1;
      const close = start;
      const closing = sample(close, [
        route(close, [4433, 1100], "private", "model", close),
      ]);
      return limitReport({
        closing,
        latest: undefined,
        close,
        now: start,
        since: undefined,
        reserve: 0.2,
      });
    });
    const layer = serve(limitsLive(read)).pipe(
      Layer.provideMerge(
        testLayer({
          name: "watch",
          caller: { worker },
          onEvent: (event) => {
            events.push(event);
          },
        })
      )
    );
    const result = await Effect.runPromise(
      TestClock.setTime(start).pipe(
        Effect.andThen(call(liveLimits, {})),
        Effect.result,
        Effect.provide(layer.pipe(Layer.provideMerge(TestClock.layer())))
      )
    );
    assert.equal(liveLimits.observable, false);
    assert.equal(reads, Number(worker === "gateway"));
    assert.equal(result._tag, worker === "gateway" ? "Success" : "Failure");
    assert.doesNotMatch(
      eventText(events),
      /percent|nextReset|private|55.67|expiresAt/u
    );
  }
);

test("five Claude rows fit alongside both Codex rows and Fable keeps its own clock", () => {
  const a = route(start, [0, 0, 0, 0, 0, 0, 8600], "private");
  const account = {
    ...a,
    windows: a.windows.map((w) =>
      w.claudeWindow === "seven_day_fable"
        ? { ...w, resetAt: start + 195 * minute }
        : w
    ),
  };
  const codex = { ...route(start, [0, 0], "second"), provider: "codex" };
  const report = live([account, codex]);
  assert.ok(Schema.is(LiveLimitsView)(report));
  assert.equal(report.rows.length, 7);
  const fable = report.rows.find((r) => r.name === "Fable");
  assert.ok(fable?.cadence === "live");
  assert.equal(fable.percent, 14);
  assert.equal(fable.nextReset, start + 195 * minute);
  const closing = sample(start, [account]);
  const rough = limitReport({
    closing,
    latest: closing,
    close: start,
    now: start,
    since: undefined,
    reserve: 0.2,
  });
  assert.deepEqual(rough?.rows.at(-1), {
    provider: "claude",
    name: "Fable",
    total: 1,
    measured: 1,
    without: 0,
    upper: 20,
    cadence: "quarter",
  });
});

const weekly = (account: string) => {
  const a = route(start, [0, 6000], account);
  return { ...a, windows: a.windows.slice(1) };
};

test("a plan without a five-hour limit is counted apart from an unread one", () => {
  const both = route(start, [2000, 4000], "both");
  const unread: Route = {
    ...both,
    account: "unread",
    healthy: false,
    windows: [],
    unavailable: true,
  };
  const report = live([both, weekly("one"), weekly("two"), unread]);
  assert.ok(Schema.is(LiveLimitsView)(report));
  assert.deepEqual(
    report.rows.map((r) => [
      r.name,
      percent(r),
      r.measured,
      r.total,
      r.without,
    ]),
    [
      ["Session", 80, 1, 2, 2],
      ["Weekly", 46.67, 3, 4, 0],
    ]
  );
  const shared = {
    ...weekly("one"),
    windows: weekly("one").windows.map((w) => ({ ...w, shared: true })),
  };
  const keys = live([both, shared, { ...shared, account: "second key" }]);
  assert.deepEqual(
    keys?.rows.map((r) => [r.measured, r.total, r.without]),
    [
      [1, 1, 1],
      [2, 2, 0],
    ]
  );
});

const idle = (a: Route): Route => ({
  ...a,
  windows: a.windows.map((w) => ({ ...w, resetAt: null })),
});

test("an unused Claude limit keeps its balance and never invents a reset", () => {
  const used = route(start, [5000, 5000], "used");
  const mixed = live([used, idle(route(start, [0, 0], "idle"))]);
  assert.ok(Schema.is(LiveLimitsView)(mixed));
  const [first] = mixed.rows;
  assert.ok(first?.cadence === "live");
  assert.equal(first.percent, 75);
  assert.equal(first.nextReset, start + 300 * minute);
  assert.equal(first.resetTogether, false);
  const alone = live([idle(route(start, [0, 0]))]);
  assert.ok(Schema.is(LiveLimitsView)(alone));
  const [only] = alone.rows;
  assert.ok(only?.cadence === "live");
  assert.equal(only.percent, 100);
  assert.equal(only.nextReset, null);
  assert.equal(only.resetTogether, false);
  assert.equal(currentLimits(alone, only.validUntil - 1)?.rows.length, 2);
  assert.equal(currentLimits(alone, only.validUntil), undefined);
  assert.deepEqual(
    live([{ ...idle(route(start, [0, 0])), provider: "codex" }])?.rows,
    []
  );
});

test("a provider clock just ahead never promises a reset beyond one period", () => {
  const a = route(start, [0, 0]);
  const ahead = {
    ...a,
    windows: a.windows.map((w) => ({
      ...w,
      resetAt: start + (w.periodMs ?? 0) + 30_000,
    })),
  };
  const report = live([ahead]);
  assert.ok(Schema.is(LiveLimitsView)(report));
  const [first] = report.rows;
  assert.ok(first?.cadence === "live");
  assert.equal(first.nextReset, start + 300 * minute);
});
