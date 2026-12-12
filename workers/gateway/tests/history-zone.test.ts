import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";

import { HistoryFile } from "../src/environment.ts";
import {
  historyStatus,
  historySync,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../src/history-contract.ts";
import { settings } from "../src/settings.ts";
import { TimeZone, hostTimeZone } from "../src/usage/time-zone.ts";
import { tagOf } from "./harness.ts";
import { event, historyHarness } from "./history-fixtures.ts";

void test("the time zone must be an Intl-supported IANA name and defaults to the host", () => {
  const valid = Schema.is(TimeZone);
  assert.ok(valid(hostTimeZone));
  assert.equal(
    hostTimeZone,
    Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  );
  assert.ok(valid("UTC"));
  assert.ok(valid("America/New_York"));
  assert.ok(!valid("Example/Invalid"));
  assert.ok(!valid("+03:00"));
  assert.ok(!valid(""));
});

void test("the worker's environment chooses its history directory", (context) => {
  const directory = path.resolve("fixture-data");
  const previous = process.env.GATEWAY_DATA_DIR;
  context.after(() => {
    if (previous === undefined) {
      delete process.env.GATEWAY_DATA_DIR;
    } else {
      process.env.GATEWAY_DATA_DIR = previous;
    }
  });
  process.env.GATEWAY_DATA_DIR = directory;
  const decoded = Schema.decodeUnknownSync(settings.schema)({
    historyPath: "ignored.sqlite",
  });
  assert.equal(decoded.timeZone, hostTimeZone);
  assert.ok(!Object.hasOwn(decoded, "historyPath"));
  assert.equal(
    Effect.runSync(HistoryFile),
    path.join(directory, "history.sqlite")
  );
});

await test("an existing history file re-buckets retained rows when the configured time zone changes", async (context) => {
  const range = { from: "2026-02-27T05:00:00Z", to: "2026-03-02T05:00:00Z" };
  const rows = [event(1, Date.parse("2026-03-01T02:30:00Z"))];
  const before = historyHarness(context, { rows });
  assert.equal(await tagOf(before.run(call(historySync, {}))), "Success");
  const utc = await before.run(call(usageOverview, range));
  assert.ok(utc._tag === "Success");
  assert.equal(utc.success.timezone, "UTC");
  assert.equal(
    utc.success.daily[0]?.buckets[0]?.at,
    "2026-03-01T00:00:00.000Z"
  );

  // Databases created before the configurable calendar have no zone metadata.
  const db = new DatabaseSync(before.path);
  try {
    db.exec("DROP TABLE history_zone");
  } finally {
    db.close();
  }

  const timeZone = "America/New_York";
  const after = historyHarness(context, { rows, path: before.path, timeZone });
  const [overview, series, accounts, forecast, status] = await Promise.all([
    after.run(call(usageOverview, range)),
    after.run(call(usageSeries, range)),
    after.run(call(usageAccounts, range)),
    after.run(call(usageForecast, range)),
    after.run(call(historyStatus, {})),
  ]);
  assert.ok(
    overview._tag === "Success" &&
      series._tag === "Success" &&
      accounts._tag === "Success"
  );
  assert.ok(forecast._tag === "Success" && status._tag === "Success");
  const bucket = "2026-02-28T05:00:00.000Z";
  assert.equal(overview.success.daily[0]?.buckets[0]?.at, bucket);
  assert.equal(series.success.groups[0]?.buckets[0]?.at, bucket);
  assert.equal(accounts.success.groups[0]?.buckets[0]?.at, bucket);
  for (const value of [
    overview.success,
    series.success,
    accounts.success,
    forecast.success.forecasts,
    status.success,
  ]) {
    assert.equal(value.timezone, timeZone);
  }
  assert.deepEqual(status.success.rowsByMonth, [{ month: "2026-02", rows: 1 }]);
  assert.equal(after.requests.length, 0);
});

await test("the heatmap assigns requests on either side of a fractional-offset hour", async (context) => {
  const rows = [
    event(1, Date.parse("2026-03-01T01:00:00Z")),
    event(2, Date.parse("2026-03-01T01:15:00Z")),
    event(3, Date.parse("2026-03-01T01:20:00Z")),
  ];
  const stub = historyHarness(context, { rows, timeZone: "Asia/Kathmandu" });
  assert.equal(await tagOf(stub.run(call(historySync, {}))), "Success");
  const result = await stub.run(
    call(usageOverview, {
      from: "2026-03-01T01:00:00Z",
      to: "2026-03-01T02:15:00Z",
    })
  );
  assert.ok(result._tag === "Success");
  const cells = result.success.heatmap.cells.filter(
    ({ provider }) => provider === null
  );
  assert.deepEqual(
    cells.map(({ hour, requests, sampleHours }) => ({
      hour,
      requests,
      sampleHours,
    })),
    [{ hour: 7, requests: 2, sampleHours: 1 }]
  );
});
