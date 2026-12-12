import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { Effect, Logger, Schema } from "effect";
import { call } from "iii-effect";

import { HistoryFile, HistoryPricesUrl } from "../src/environment.ts";
import {
  historyStatus,
  historySync,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../src/history-contract.ts";
import { settings } from "../src/settings.ts";
import { rebucketBatch } from "../src/usage/history-maintenance.ts";
import { historySource } from "../src/usage/history-sync.ts";
import { TimeZone, hostTimeZone } from "../src/usage/time-zone.ts";
import { tagOf } from "./harness.ts";
import {
  event,
  historyHarness,
  managerUrl,
  pricesUrl,
} from "./history-fixtures.ts";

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

await test("a stored prices URL is ignored and only the environment chooses the catalogue", async (context) => {
  const previous = process.env.GATEWAY_PRICES_URL;
  context.after(() => {
    if (previous === undefined) {
      delete process.env.GATEWAY_PRICES_URL;
    } else {
      process.env.GATEWAY_PRICES_URL = previous;
    }
  });
  process.env.GATEWAY_PRICES_URL = pricesUrl;
  const messages: string[] = [];
  const decode = Schema.decodeUnknownEffect(settings.schema);
  const decoded = await Effect.runPromise(
    Effect.all([
      decode({ historyPricesUrl: "obsolete address" }),
      decode({ historyPricesUrl: 12 }),
      HistoryPricesUrl,
    ]).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            messages.push(JSON.stringify(message));
          }),
        ])
      )
    )
  );
  assert.equal(decoded[2], pricesUrl);
  assert.ok(!Object.hasOwn(decoded[0], "historyPricesUrl"));
  assert.ok(!Object.hasOwn(decoded[1], "historyPricesUrl"));
  assert.equal(messages.length, 1);
  assert.match(messages[0] ?? "", /GATEWAY_PRICES_URL/u);
  assert.doesNotMatch(messages[0] ?? "", /obsolete address/u);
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
  const pending = await after.run(call(historyStatus, {}));
  assert.equal(pending._tag, "Failure");
  assert.equal(after.requests.length, 0);
  assert.equal(await tagOf(after.run(call(historySync, {}))), "Success");
  const requests = after.requests.length;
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
  assert.equal(after.requests.length, requests);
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

await test("a calendar rebuild commits in batches, hides mixed buckets, and resumes in the next sync", async (context) => {
  const at = Date.parse("2026-03-01T02:30:00Z");
  const rows = Array.from({ length: 2001 }, (_, index) => event(index + 1, at));
  const before = historyHarness(context, { rows });
  assert.equal(await tagOf(before.run(call(historySync, {}))), "Success");
  const timeZone = "America/New_York";
  const db = new DatabaseSync(before.path);
  try {
    assert.equal(
      rebucketBatch(db, historySource("main", managerUrl), timeZone),
      true
    );
    assert.deepEqual(
      db
        .prepare(
          "SELECT day, count(*) AS rows FROM events GROUP BY day ORDER BY day"
        )
        .all()
        .map(({ day, rows: count }) => [day, count]),
      [
        ["2026-02-28", 2000],
        ["2026-03-01", 1],
      ]
    );
  } finally {
    db.close();
  }
  const after = historyHarness(context, { rows, path: before.path, timeZone });
  const during = await after.run(call(historyStatus, {}));
  assert.ok(during._tag === "Failure");
  assert.match(during.failure.message, /rebuilding its history calendar/u);
  assert.equal(after.requests.length, 0);
  assert.equal(await tagOf(after.run(call(historySync, {}))), "Success");
  const finished = await after.run(call(historyStatus, {}));
  assert.ok(finished._tag === "Success");
  assert.equal(finished.success.timezone, timeZone);
  assert.deepEqual(finished.success.rowsByMonth, [
    { month: "2026-02", rows: 2001 },
  ]);
});
