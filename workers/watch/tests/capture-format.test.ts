import assert from "node:assert/strict";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import { Schema } from "effect";
import { test } from "vitest";

import {
  compactCapture,
  compactWindows,
  openCapture,
} from "../src/capture-format.ts";
import {
  counterName,
  decodeCapture,
  encodeCapture,
  modelLimit,
} from "../src/capture-layout.ts";
import { RecordedMinute } from "../src/contracts.ts";
import { forecastTier, forecastWindows } from "../src/forecast-size.ts";
import { aggregateHistory } from "../src/history.ts";
import { ranks, replayPosition } from "../src/reading-order.ts";
import { makeReplay } from "../src/replay.ts";
import { planningWarning } from "../src/stored-reading.ts";
import { minute, week } from "./planning-data.ts";

type Minute = typeof RecordedMinute.Type;

const reopen = (row: Minute) => {
  const decoded = decodeCapture(encodeCapture(row));
  assert.ok("v" in decoded);
  const actual = openCapture(decoded, ranks(row.routes));
  assert.deepEqual(actual, row);
  assert.deepEqual(actual.routes.map(replayPosition), ranks(row.routes));
  return actual;
};

const route = (account: string, model: string, at: number) => {
  const provider = "claude";
  return {
    account,
    model,
    provider,
    connected: true,
    healthy: true,
    observedAt: at,
    maxStreams: 1,
    streams: 0,
    billing: "quota" as const,
    windows: [
      "five_hour",
      "seven_day",
      "seven_day_opus",
      "seven_day_sonnet",
      "seven_day_oauth_apps",
      "seven_day_cowork",
    ].map((name, i) => ({
      ...counterName(provider, `${account}-${name}`),
      bucket: `${account}-${i}`,
      cadence: "fixed" as const,
      kind: "quota" as const,
      unit: "basis_points",
      limit: 100,
      remaining: 90,
      reserved: i,
      observedAt: at,
      periodMs: i === 0 ? 18_000_000 : week,
      resetAt: week,
      shared: false,
    })),
  };
};

const multi = (accounts: number, models: number) => ({
  at: minute,
  regular: true,
  routes: Array.from({ length: accounts }, (_, i) =>
    Array.from({ length: models }, (_model, j) =>
      route(`slot-${i}`, `model-${j}`, minute)
    )
  ).flat(),
});

test("legacy and compact captures give the same addition limit across model routes", () => {
  for (const [accounts, expected] of [
    [8, 20],
    [14, 8],
    [16, undefined],
  ] as const) {
    const legacy = multi(accounts, 2);
    for (const sample of [legacy, reopen(legacy)]) {
      assert.equal(forecastWindows(sample), accounts * 6);
      assert.equal(forecastTier(forecastWindows(sample))?.cumulative, expected);
    }
  }
  const legacy = multi(10, 2);
  assert.equal(planningWarning(legacy), "windows");
  assert.equal(planningWarning(reopen(legacy)), null);
  const changed = legacy.routes[1]?.windows[0];
  assert.ok(changed);
  changed.remaining -= 1;
  assert.equal(forecastWindows(legacy), 61);
  assert.equal(forecastWindows(reopen(legacy)), 61);
});

test("four and eight models share observations, never their tie order or counter identity", () => {
  for (const count of [1, 4, 8]) {
    const row = multi(10, count);
    const actual = reopen(row);
    const view = compactCapture(actual);
    assert.ok(view);
    assert.equal(view.pattern.accounts, 10);
    assert.equal(view.pattern.windows, 60);
    assert.equal(view.values.length, 260);
    assert.equal(view.order.length, 10 * count);
    assert.equal(planningWarning(actual), null);
    const windows = compactWindows(actual, "claude");
    assert.equal(windows?.length, 60);
    assert.equal(windows?.[2]?.claudeWindow, "seven_day_opus");
    assert.equal(windows?.[2]?.models.length, count);
  }
  assert.equal(planningWarning(reopen(multi(18, 1))), null);
  for (const count of [19, 30]) {
    assert.equal(planningWarning(reopen(multi(count, 1))), "windows");
  }
});

test("route health and occupancy never multiply identical account windows", () => {
  const row = multi(18, 2);
  const mixed = reopen({
    ...row,
    routes: row.routes.map((r, i) =>
      i % 2 === 0
        ? r
        : {
            ...r,
            healthy: false,
            streams: 1,
            observedAt: r.observedAt - 1,
          }
    ),
  });
  const view = compactCapture(mixed);
  assert.equal(view?.pattern.windows, 108);
  assert.equal(view?.pattern.accounts, 18);
  assert.equal(planningWarning(mixed), null);
  assert.equal(compactWindows(mixed, "claude")?.[0]?.models.length, 2);
  assert.equal(view?.pattern.links[1]?.windowsAt, 0);
  assert.equal(view?.pattern.links[1]?.at, 1);
  const conflict = reopen({
    ...row,
    routes: mixed.routes.map((r, i) =>
      i === 1
        ? {
            ...r,
            windows: r.windows.map((w, j) =>
              j === 0 ? { ...w, remaining: 80 } : w
            ),
          }
        : r
    ),
  });
  assert.equal(compactCapture(conflict)?.pattern.windows, 109);
  assert.equal(planningWarning(conflict), "windows");
});

test("subsets, conflicts, shared quotas and stale observations agree with expanded history", () => {
  const first = route("one", "z", minute);
  const second = route("one", "a", minute);
  const row = {
    at: minute,
    routes: [
      { ...first, windows: first.windows.slice(0, 3) },
      { ...second, windows: second.windows.filter((_, i) => i !== 2) },
    ],
  };
  const windows = compactWindows(reopen(row), "claude");
  assert.deepEqual(windows?.[0]?.models, ["a", "z"]);
  assert.deepEqual(windows?.[2]?.models, ["z"]);
  assert.deepEqual(windows?.[3]?.models, ["a"]);
  for (const change of [
    {},
    { remaining: 25 },
    { shared: true },
    { observedAt: 0 },
    { limit: null },
    { resetAt: null },
  ]) {
    const sample = {
      at: minute,
      routes: [
        first,
        {
          ...second,
          windows: second.windows.map((w) => ({ ...w, ...change })),
        },
      ],
    };
    const compact = reopen(sample);
    const options = {
      now: minute * 2,
      providers: [],
      operations: [],
      enrollment: { since: 0, intervals: [] },
      periodCount: 1,
    };
    assert.deepEqual(
      aggregateHistory({ ...options, readings: [compact] }),
      aggregateHistory({ ...options, readings: [sample] })
    );
  }
});

test("compact rows reject extra timestamp fields, invalid times and non-numeric balances", () => {
  const raw = decodeCapture(encodeCapture(multi(1, 1)));
  assert.ok("v" in raw);
  const decode = (
    changes: { routes: readonly unknown[] } | { values: unknown }
  ) =>
    decodeCapture(JSON.stringify({ ...raw, ...changes }), {
      onExcessProperty: "error",
    });
  for (const stamp of [
    null,
    {},
    [],
    { observedAt: 1, extra: true },
    { observedAt: "1" },
    { observedAt: -1 },
    { observedAt: 1.5 },
    { observedAt: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.throws(() => decode({ routes: [...raw.routes, stamp] }));
  }
  for (const values of [null, {}, [1, null], [1, "2"]]) {
    assert.throws(() => decode({ values }));
  }
  assert.throws(() =>
    decodeCapture(
      JSON.stringify({ ...raw, values: ["overflow"] }).replace(
        '"overflow"',
        "1e400"
      ),
      { onExcessProperty: "error" }
    )
  );
});

test("the bounds reject extra models and bytes without truncation and the counter name is closed", () => {
  assert.equal(modelLimit(multi(1, 9).routes), "models_per_account");
  assert.equal(modelLimit([route("one", "é".repeat(64), minute)]), null);
  assert.equal(
    modelLimit([route("one", "é".repeat(65), minute)]),
    "model_label_bytes"
  );
  assert.deepEqual(counterName("claude", "opaque-free_string"), {});
  assert.deepEqual(counterName("codex", "opaque-seven_day"), {});
  const raw = decodeCapture(encodeCapture(multi(1, 1)));
  assert.ok("v" in raw);
  assert.throws(() =>
    decodeCapture(JSON.stringify({ ...raw, v: 3 }), {
      onExcessProperty: "error",
    })
  );
  assert.throws(() =>
    openCapture({ ...raw, values: raw.values.slice(1) }, [0])
  );
  assert.throws(() => openCapture(raw, [1]));
  assert.throws(() =>
    openCapture(
      {
        ...raw,
        layout: deflateRawSync(
          inflateRawSync(Buffer.from(raw.layout, "base64url"))
            .toString()
            .replace("seven_day_opus", "unknown")
        ).toString("base64url"),
      },
      [0]
    )
  );
  assert.ok(Schema.is(RecordedMinute)(reopen(multi(1, 1))));
});

// A tenth, initially idle route changes the first selection. A later
// burst can then fail even though all nine original routes are present.
const bursts = (count: number, middle: number) => {
  const accounts = ["a", "c", "d", "e", "f", "g", "h", "i", "j", "b"].slice(
    0,
    count
  );
  const balances = new Map([
    ["a", [90, 50, 50, 10]],
    ["c", [80, 80, 80 - middle, 80 - middle]],
  ]);
  return [0, 1, 2, 3].map((i) => {
    const at = (i + 1) * minute;
    return {
      at,
      routes: accounts.map((account) => ({
        ...route(account, "base", at),
        streams:
          account === "a" || (i < 3 && ["b", "c"].includes(account)) ? 0 : 1,
        windows: [
          {
            bucket: account,
            cadence: "fixed" as const,
            kind: "quota" as const,
            unit: "tokens",
            limit: 100,
            remaining: balances.get(account)?.[i] ?? 100,
            reserved: 0,
            observedAt: at,
            periodMs: week,
            resetAt: week - 3_600_000,
            shared: false,
          },
        ],
      })),
    };
  });
};

test("replay keeps the nine versus ten account counterexamples at every reserve", () => {
  for (const middle of [45, 70]) {
    for (const count of [9, 10]) {
      const history = bursts(count, middle);
      const provider = {
        provider: "claude",
        paid: count,
        healthy: count,
        monthlyUsdPerAccount: 10,
        fixedMonthlyUsd: 0,
        sharedCapacity: false,
        weeklyCapacityPerAccount: 100,
        periods: [],
        stale: false,
        resetsAmbiguous: false,
        unknownLimit: false,
        blockedWorkUnquantified: false,
      };
      const trials = (rows: readonly Minute[]) => {
        const replay = makeReplay(provider, rows, () => 1, "a", rows.at(-1), 0);
        assert.ok(replay);
        return Array.from({ length: 101 }, (_, points) =>
          replay({
            provider: "claude",
            accountCount: count,
            sharedCapacity: false,
            headcount: 1,
            weeklyDemand: 80 + middle,
            reserve: points / 100,
            peaks: [],
          })
        );
      };
      const full = trials(history);
      assert.deepEqual(trials(history.map(reopen)), full);
      const withTenth = middle === 45 ? 5 : -1;
      assert.equal(
        full.findLastIndex((r) => r.feasible),
        count === 9 ? 10 : withTenth
      );
    }
  }
});

test("the last forecast tier is separate from the account and window storage limits", () => {
  for (const accounts of [40, 41]) {
    const row = multi(accounts, 1);
    for (const item of row.routes) {
      item.windows.length = 1;
    }
    assert.equal(
      planningWarning(reopen(row)),
      accounts === 40 ? null : "accounts"
    );
  }
  for (const count of [94, 95, 108, 109]) {
    const row = multi(Math.ceil(count / 6), 2);
    for (const item of row.routes.slice(-2)) {
      item.windows.length = count % 6 || 6;
    }
    const capture = reopen(row);
    assert.equal(forecastWindows(capture), count);
    assert.equal(
      forecastTier(forecastWindows(capture))?.cumulative,
      count > 94 ? undefined : 8
    );
    assert.equal(planningWarning(capture), count > 108 ? "windows" : null);
  }
});
