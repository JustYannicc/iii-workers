import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { alerts, pausedRecoveries, timeAlerts } from "../src/alarms.ts";
import { RecordedMinute } from "../src/contracts.ts";
import type { MeteredInventory } from "../src/metered-coverage.ts";
import {
  inventoryKnown,
  monitorReadings,
  unverifiedReadings,
} from "../src/monitor-readings.ts";
import type { MonitorInventory } from "../src/monitor-readings.ts";
import { forecast } from "../src/runway.ts";
import { inventorySource } from "../src/scheduled-inventory.ts";
import { meteredExample } from "./metered-example.ts";

const minute = 60_000;
const { readings, expected } = meteredExample();
const provider = "example";
const now = readings.now + 15_000;
const slots = ["a".repeat(64), "b".repeat(64)] as const;
const buckets = new Map([
  ["short", "1".repeat(64)],
  ["long", "2".repeat(64)],
  ["spend", "3".repeat(64)],
]);
const alias = (name: string) => {
  const token = buckets.get(name);
  assert.ok(token !== undefined);
  return token;
};

// Declare both slots and every counter before any capture is selected.
const project: MeteredInventory = {
  ...expected,
  aliases: slots,
  windows: expected.windows.map((w) => ({ ...w, bucket: alias(w.bucket) })),
};
const scope: MonitorInventory = new Map([[provider, project]]);
const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(RecordedMinute))
);

const history = (short = 20) =>
  readings.history.map((row) => ({
    at: row.at,
    regular: true as const,
    routes: row.routes.flatMap((route) =>
      slots.map((account) => ({
        ...route,
        account,
        windows: route.windows.map((w) => {
          const rate = w.bucket === "short" ? short - 20 : 1000;
          const extra = w.kind === "spend" ? 2_000_000 : rate;
          return {
            ...w,
            bucket: alias(w.bucket),
            remaining: w.remaining + extra,
          };
        }),
      }))
    ),
  }));

const inspect = (
  rows: readonly (typeof RecordedMinute.Type)[],
  inventory?: MonitorInventory,
  at = now
) => {
  const samples = decode(JSON.stringify(rows));
  const latest = monitorReadings(samples, at, inventory);
  const { status } = latest;
  const evidence = {
    ...latest,
    unverifiedReadings: unverifiedReadings(latest.current, inventory, at),
    annualLimit: null,
    breaches: new Set<string>(),
    failures: new Map([[provider, false]]),
    projection: { asOf: null, enrolled: null, stages: [] },
    missing: status.asOf === null || at - status.asOf >= 2 * minute,
  };
  const signals = alerts(evidence);
  const paused = pausedRecoveries(evidence).get(provider);
  return {
    ...latest,
    signals,
    paused,
    row: status.providers.find((r) => r.provider === provider),
  };
};

const held = (
  rows: readonly (typeof RecordedMinute.Type)[],
  inventory: MonitorInventory = scope
) => {
  const { row, paused, signals } = inspect(rows, inventory);
  assert.equal(row?.state, "learning");
  assert.equal(row.healthy, 0);
  assert.equal(row.exhaustionAt, null);
  assert.equal(row.nextResetAt, null);
  assert.equal(row.deficit, null);
  assert.equal(row.unit, null);
  assert.equal(paused?.has("capacity"), true);
  assert.equal(paused?.has("failures"), false);
  assert.ok(!signals.some((s) => s.kind === "capacity"));
};

test("a tight rate limit omitted for the entire hour cannot clear a capacity incident", () => {
  const rows = history();
  for (const row of rows) {
    for (const route of row.routes) {
      route.windows.shift();
    }
  }
  const unchecked = inspect(rows);
  assert.equal(unchecked.row?.state, "healthy");
  assert.equal(unchecked.paused?.has("capacity"), false);
  assert.deepEqual(inspect(rows, new Map()), unchecked);
  held(rows);
  assert.equal(inspect(rows, scope).paused?.has("readings"), true);
  for (const row of rows) {
    for (const route of row.routes) {
      const long = route.windows.find((w) => w.bucket === alias("long"));
      assert.ok(long);
      long.remaining -= 1000;
    }
  }
  assert.equal(inspect(rows).row?.exhaustionAt, now + 4 * minute);
  held(rows);
});

test("complete shared balances retain the first miss and only a complete clear minute allows recovery", () => {
  for (const [balance, delay, severity] of [
    [20, 4, "warning"],
    [5, 1, "critical"],
  ] as const) {
    const rows = history(balance);
    const checked = inspect(rows, scope);
    assert.equal(checked.row?.exhaustionAt, now + delay * minute);
    assert.equal(checked.row?.nextResetAt, readings.now + 8 * minute);
    assert.equal(checked.row?.paid, 2);
    assert.equal(checked.row?.healthy, 2);
    assert.deepEqual(
      checked.signals.map((s) => [s.kind, s.severity]),
      [["capacity", severity]]
    );
    assert.ok(!JSON.stringify(checked.signals).includes(slots[0]));
  }
  const clear = inspect(history(180), scope);
  assert.equal(clear.row?.state, "healthy");
  assert.equal(clear.paused?.has("capacity"), false);
  assert.equal(clear.paused?.has("readings"), false);
  assert.deepEqual(clear.signals, []);
});

test("last-minute omissions, different aliases and incomplete declarations withhold the estimate", () => {
  const rows = history();
  const last = rows.at(-1);
  assert.ok(last);
  for (const route of last.routes) {
    route.windows.shift();
    route.streams = route.maxStreams;
  }
  assert.equal(inspect(rows).row?.state, "exhausted");
  held(rows);
  const complete = history(180);
  for (const declaration of [
    null,
    { ...project, aliases: [slots[0], "c".repeat(64)] },
    { ...project, model: "another" },
    { ...project, provider: "another" },
  ]) {
    const declared = new Map([[provider, declaration]]);
    held(complete, declared);
    assert.equal(inspect(complete, declared).paused?.has("readings"), true);
  }
  const malformed = {
    ...project,
    windows: project.windows.map((w) => ({ ...w, bucket: "unknown" })),
  };
  held(complete, new Map([[provider, malformed]]));
  const past = complete.at(10);
  assert.ok(past);
  past.routes.pop();
  held(complete);
  assert.equal(inspect(complete, scope).paused?.has("readings"), false);
});

test("a missing provider cannot borrow another provider's balances or recovery", () => {
  const rows = history(180).map((r) => ({
    ...r,
    routes: [
      ...r.routes,
      ...r.routes.map((x) => ({ ...x, provider: "other" })),
    ],
  }));
  const middle = rows.at(18);
  assert.ok(middle);
  middle.routes = middle.routes.filter((r) => r.provider === "other");
  held(rows);
  const last = rows.at(-1);
  assert.ok(last);
  last.routes = last.routes.filter((r) => r.provider === "other");
  const result = inspect(rows, scope);
  assert.equal(result.row, undefined);
  assert.deepEqual(result.status.providers, inspect(rows).status.providers);
  assert.equal(result.status.providers[0]?.state, "healthy");
  const absent = rows.map((r) => ({
    ...r,
    routes: r.routes.filter((x) => x.provider === "other"),
  }));
  assert.equal(inspect(absent, scope).row, undefined);
});

test("only regular samples can establish checked coverage", () => {
  const rows = history();
  const extra = { at: readings.now + 1000, routes: [], regular: false };
  assert.deepEqual(inspect([...rows, extra], scope), inspect(rows, scope));
  const gap = rows.map((row, i) =>
    i === 10 ? { at: row.at, routes: row.routes, regular: false } : row
  );
  held(gap);
  const stale = inspect([...rows, extra], scope, readings.now + 2 * minute);
  assert.equal(stale.row?.state, "stale");
  assert.equal(stale.row.exhaustionAt, null);
  assert.ok(timeAlerts(stale.signals).some((s) => s.state === "unknown"));
  const untagged = history(180).map(({ at, routes }) => ({ at, routes }));
  assert.equal(inspect(untagged).row?.state, "healthy");
  assert.equal(inspect(untagged, scope).row?.state, "stale");
  assert.equal(
    inspect(
      untagged.map((r) => ({ ...r, regular: false })),
      scope
    ).status.asOf,
    null
  );
});

test("a stale counter pauses capacity while fresh evidence on another provider stays usable", () => {
  const rows = history().map((r) => ({
    ...r,
    routes: [
      ...r.routes,
      ...r.routes.map((x) => ({
        ...x,
        provider: "other",
        windows: structuredClone(x.windows),
      })),
    ],
  }));
  for (const r of rows.at(-1)?.routes ?? []) {
    if (r.provider === provider) {
      for (const w of r.windows) {
        w.observedAt = now - 2 * minute;
      }
    }
  }
  const result = inspect(rows, scope);
  assert.equal(result.row?.exhaustionAt, null);
  assert.equal(result.row?.nextResetAt, null);
  assert.deepEqual(
    result.status.providers.find((r) => r.provider === "other"),
    inspect(rows).status.providers.find((r) => r.provider === "other")
  );
  assert.ok(
    result.signals.some((s) => s.provider === "other" && s.kind === "capacity")
  );
  assert.ok(
    timeAlerts(result.signals).some(
      (s) => s.kind === "readings" && s.provider === provider
    )
  );
  assert.equal(result.row?.state, "stale");
  assert.ok(
    timeAlerts(result.signals).some(
      (s) => s.provider === provider && s.state === "unknown"
    )
  );
});

test("a public heartbeat cannot count an absent or unverified provider as healthy", () => {
  const valid = inspect(history(180), scope).status;
  assert.equal(inventoryKnown(valid, scope), true);
  assert.equal(inventoryKnown(valid, new Map([["missing", project]])), false);
  const unknown = inspect(history(180), new Map([[provider, null]])).status;
  assert.equal(inventoryKnown(unknown, scope), false);
  assert.equal(inventoryKnown(unknown), true);
});

test("a missing regular minute cannot hide inside a fresh interval", () => {
  for (const balance of [20, 180]) {
    const rows = history(balance);
    const delayed = rows.at(9);
    assert.ok(delayed);
    delayed.at += 1;
    const control = inspect(rows, scope);
    assert.equal(control.row?.state, balance === 20 ? "low" : "healthy");
    const gap = rows.map((r, i) =>
      i === 10 ? { at: r.at, routes: r.routes, regular: false } : r
    );
    assert.equal(inspect(gap).row?.state, control.row?.state);
    held(gap);
    assert.equal(inspect(gap, scope).paused?.has("readings"), false);
  }
});

// The forecast fields the status row has carried since before the reader.
const pick = (row: ReturnType<typeof forecast>) => ({
  deficit: row.deficit,
  exhaustionAt: row.exhaustionAt,
  healthy: row.healthy,
  nextResetAt: row.nextResetAt,
  paid: row.paid,
  provider,
  state: row.state,
  unit: row.unit,
});

test("without meteredProviders nothing is read and the capture is forecast as before", () => {
  assert.equal(
    inventorySource(undefined, "fixture", "/missing/watch.json", []),
    undefined
  );
  for (const legacy of [false, true]) {
    const rows = decode(JSON.stringify(history(180))).map((row) =>
      legacy ? { at: row.at, routes: row.routes } : row
    );
    const last = rows.at(-1);
    assert.ok(last);
    const extra = { ...last, at: now - 1000, regular: false as const };
    const latest = monitorReadings([...rows, extra], now);
    assert.equal("current" in latest, false);
    assert.deepEqual(latest.status.providers, [
      pick(forecast(provider, rows, now)),
    ]);
    assert.equal(latest.status.asOf, last.at);
    assert.deepEqual(latest.routes, last.routes);
    assert.equal(inventoryKnown(latest.status), true);
    assert.equal(unverifiedReadings(undefined, undefined, now).size, 0);
  }
});
