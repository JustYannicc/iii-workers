import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  historyStatus,
  historySync,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../src/contracts.ts";
import {
  addUsageDays,
  usageDay,
  usageDayStart,
} from "../src/usage/calendar.ts";
import { FIXTURE_NOW as now } from "./fixtures.ts";
import {
  assertNothingPrivate,
  emailCallers,
  harness,
  instance,
} from "./harness.ts";
import {
  account,
  event,
  historyHarness,
  historyKey,
  lab,
  managerUrl,
  model,
} from "./history-fixtures.ts";

const iso = (at: number) => new Date(at).toISOString();
const hour = 3_600_000;
const day = 24 * hour;

test("usage by account gives email only to the app caller", async (context) => {
  const rows = [event(1, now - hour)];
  const seeded = historyHarness(context, { rows });
  const synced = await seeded.run(call(historySync, {}));
  assert.ok(synced._tag === "Success");
  const range = { from: iso(now - day), to: iso(now) };
  // One caller at a time: each harness opens the history file as its own store, and a gateway
  // never has two stores on one file at once.
  const sees = async ({ caller, seesEmail }: (typeof emailCallers)[number]) => {
    const { run } = historyHarness(context, {
      caller,
      path: seeded.path,
      rows,
    });
    const result = await run(call(usageAccounts, range));
    assert.ok(result._tag === "Success");
    const display = result.success.groups[0]?.accountDisplay;
    assert.ok(display);
    assert.equal(display.label, "claude-bbbbbb");
    assert.equal("email" in display, seesEmail);
    assert.equal("index" in display, seesEmail);
    if (seesEmail) {
      assert.equal(display.email, "active@example.com");
    } else {
      assertNothingPrivate(JSON.stringify(result.success));
    }
  };
  await Effect.runPromise(
    Effect.forEach(
      emailCallers,
      (each) =>
        Effect.promise(async () => {
          await sees(each);
        }),
      {
        discard: true,
      }
    )
  );
});

test("startup, history reads and sync leave SQLite untouched without a history route", async (context) => {
  const folder = mkdtempSync(path.join(tmpdir(), "gateway-no-history-"));
  context.onTestFinished(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const historyFile = path.join(folder, "data", "history.sqlite");
  const range = { from: iso(now - day), to: iso(now) };
  const historyReads = Effect.all([
    Effect.result(call(historyStatus, {})),
    Effect.result(call(usageOverview, range)),
    Effect.result(call(usageSeries, range)),
    Effect.result(call(usageForecast, range)),
    Effect.result(call(usageAccounts, range)),
    Effect.result(call(historySync, {})),
  ]);
  const available = harness({}, { historyFile, startHistory: true });
  const empty = await available.run(historyReads);
  assert.ok(empty._tag === "Success");
  assert.ok(empty.success.every((result) => result._tag === "Success"));
  assert.equal(existsSync(path.dirname(historyFile)), false);

  const blocked = harness(
    {},
    {
      destinations: new Map(),
      historyFile,
      instances: [
        {
          ...instance,
          history: { adminKey: "secret://TEST_HISTORY_KEY", url: managerUrl },
        },
      ],
      startHistory: true,
    }
  );
  const refused = await blocked.run(historyReads);
  assert.ok(refused._tag === "Success");
  assert.ok(
    refused.success.every(
      (result) =>
        result._tag === "Failure" &&
        result.failure._tag === "DestinationNotAllowed"
    )
  );
  assert.equal(existsSync(path.dirname(historyFile)), false);
  assert.deepEqual([...available.seen, ...blocked.seen], []);
});

test("serves exact bounds, comparable daily groups, models, incidents, costs and account emails", async (context) => {
  const midday = usageDayStart(usageDay(now, "UTC"), "UTC") + 12 * hour;
  const from = midday - 3 * day;
  const to = midday - 2 * day;
  const rows = [
    event(1, from - day - 1),
    event(2, from),
    { ...event(3, to - 50), failed: true, fail_status_code: 429 },
    { ...event(4, to - 100), model: "unpriced-model" },
    event(5, to),
  ];
  const stub = historyHarness(context, { rows });
  const synced = await stub.run(call(historySync, {}));
  assert.equal(synced._tag, "Success");
  const range = { from: iso(from), to: iso(to) };
  const result = await stub.run(call(usageOverview, range));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { daily, previousDaily, incidents, heatmap } = result.success;
  const [dailyLab] = daily;
  assert.ok(dailyLab);
  assert.equal(dailyLab.provider, lab);
  const [start, end] = dailyLab.buckets;
  const [previousLab] = previousDaily;
  assert.ok(start && end?.details && previousLab);
  assert.deepEqual(
    dailyLab.buckets.map((bucket) => bucket.requests),
    [1, 2]
  );
  assert.equal(previousLab.buckets[0]?.requests, 1);
  assert.equal(start.at, iso(from));
  assert.equal(end.end, iso(to));
  assert.equal(end.details.tokens.total.sum, "240");
  assert.equal(end.details.apiEstimate.pricedRequests, 1);
  assert.equal(end.details.apiEstimate.excluded.unpriced, 1);
  assert.equal(Number(end.details.apiEstimate.amount), 342 / 1_000_000);
  assert.equal(incidents.requests, 2);
  assert.equal(incidents.failed, 1);
  assert.deepEqual(incidents.failures, [{ status: 429, count: 1 }]);
  assert.equal(
    heatmap.cells
      .filter((cell) => cell.provider === null)
      .reduce((sum, cell) => sum + cell.requests, 0),
    3
  );

  const models = await stub.run(call(usageSeries, range));
  assert.ok(models._tag === "Success");
  assert.deepEqual(
    models.success.groups.map((group) => group.model),
    [model, "unpriced-model"]
  );
  assert.equal(
    models.success.groups[1]?.buckets[0]?.details?.apiEstimate.amount,
    null
  );
  const accounts = await stub.run(call(usageAccounts, range));
  assert.ok(accounts._tag === "Success", JSON.stringify(accounts));
  assert.deepEqual(accounts.success.groups[0]?.key, { account, provider: lab });
  const named = accounts.success.groups[0]?.accountDisplay;
  assert.equal(named?.email, "active@example.com");
  assert.equal(named.index, account);

  const forecast = await stub.run(call(usageForecast, range));
  assert.ok(forecast._tag === "Success");
  const requests = forecast.success.forecasts.series[0]?.requests;
  assert.equal(
    requests?.status === "unavailable" ? requests.reason : "",
    "incomplete-history"
  );

  const ids = [
    historySync.id,
    usageOverview.id,
    usageSeries.id,
    usageAccounts.id,
    usageForecast.id,
  ];
  const wideEvents = await Promise.all(
    ids.map(async (id) => await stub.eventsOf(id))
  );
  for (const records of wideEvents) {
    assert.equal(records.length, 1);
    for (const privateValue of ["active@example.com", historyKey, managerUrl]) {
      assert.equal(JSON.stringify(records).includes(privateValue), false);
    }
  }
});

test("returns an empty history without a source and runs the shared forecast with enough recorded days", async (context) => {
  const from = usageDayStart(addUsageDays(usageDay(now, "UTC"), -92), "UTC");
  const range = { from: iso(from), to: iso(now) };
  const empty = await harness({}).run(
    Effect.all([call(historyStatus, {}), call(usageForecast, range)])
  );
  assert.ok(empty._tag === "Success");
  assert.equal(empty.success[0].configured, false);
  const emptyRequests = empty.success[1].forecasts.series[0]?.requests;
  assert.equal(
    emptyRequests?.status === "unavailable" ? emptyRequests.reason : "",
    "insufficient-history"
  );

  const rows = Array.from({ length: 92 }, (_, index) => {
    const at = usageDayStart(addUsageDays(usageDay(from, "UTC"), index), "UTC");
    return Array.from({ length: 40 }, (_entry, attempt) =>
      event(index * 40 + attempt, at + attempt)
    );
  }).flat();
  const stub = historyHarness(context, { rows });
  const synced = await stub.run(call(historySync, {}));
  assert.equal(synced._tag, "Success");
  const forecast = await stub.run(call(usageForecast, range));
  assert.ok(forecast._tag === "Success");
  const [total] = forecast.success.forecasts.series;
  assert.equal(total?.requests.status, "available");
  assert.ok(total.requests.status === "available");
  assert.ok(Math.abs((total.requests.nextWeek.median ?? 0) - 280) < 1e-9);
  assert.equal(total.tokens.status, "available");
  assert.equal(total.apiEstimate.status, "available");
});

test("pages account groups without skipping unattributed rows or exposing an imported email in the cursor", async (context) => {
  const rows = [
    {
      ...event(1, now - 1),
      auth_index: "",
      account_snapshot: "",
      auth_provider_snapshot: "",
    },
    {
      ...event(2, now - 2),
      auth_index: "",
      account_snapshot: "legacy@example.com",
    },
    ...Array.from({ length: 50 }, (_, index) => ({
      ...event(index + 3, now - 3),
      auth_index: `fixture-${index}`,
    })),
  ];
  const stub = historyHarness(context, { rows });
  const synced = await stub.run(call(historySync, {}));
  assert.equal(synced._tag, "Success");
  const range = { from: iso(now - day), to: iso(now) };
  const first = await stub.run(call(usageAccounts, range));
  assert.ok(first._tag === "Success" && first.success.next !== null);
  assert.equal(first.success.groups.length, 50);
  assert.equal(
    first.success.groups[0]?.accountDisplay?.kind,
    "no-account-recorded"
  );
  assert.doesNotMatch(JSON.stringify(first.success), /legacy@example.com/u);
  const second = await stub.run(
    call(usageAccounts, { ...range, cursor: first.success.next })
  );
  assert.ok(second._tag === "Success");
  assert.equal(second.success.next, null);
  assert.equal(second.success.groups.length, 2);
  const keys = [...first.success.groups, ...second.success.groups].map(
    ({ key }) => JSON.stringify(key)
  );
  assert.equal(new Set(keys).size, rows.length);
  const invalid = await stub.run(
    call(usageAccounts, {
      ...range,
      from: iso(now - 2 * day),
      cursor: first.success.next,
    })
  );
  assert.ok(invalid._tag === "Failure");
  assert.match(JSON.stringify(invalid.failure), /does not match this range/u);
});

test("heatmap averages only full hours within the selected range", async (context) => {
  const at = Math.floor(now / hour) * hour - 4 * hour;
  const rows = [
    event(1, at + 30_000),
    event(2, at + hour),
    event(3, at + 2 * hour + 30_000),
  ];
  const stub = historyHarness(context, { rows });
  const imported = await stub.run(call(historySync, {}));
  assert.equal(imported._tag, "Success");
  const partialHour = await stub.run(
    call(usageOverview, {
      from: iso(at + 10_000),
      to: iso(at + 2 * hour + 60_000),
    })
  );
  assert.ok(partialHour._tag === "Success");
  const totals = partialHour.success.heatmap.cells.filter(
    ({ provider }) => provider === null
  );
  assert.deepEqual(
    totals.map(({ requests, sampleHours }) => [requests, sampleHours]),
    [[1, 1]]
  );

  const db = new DatabaseSync(stub.path);
  db.prepare("UPDATE progress SET covered_to = ?").run(at + 2 * hour + 60_000);
  db.close();
  const partialCoverage = await stub.run(
    call(usageOverview, {
      from: iso(at + hour),
      to: iso(at + 3 * hour),
    })
  );
  assert.ok(partialCoverage._tag === "Success");
  const covered = partialCoverage.success.heatmap.cells.filter(
    ({ provider }) => provider === null
  );
  assert.deepEqual(
    covered.map(({ requests, sampleHours }) => [requests, sampleHours]),
    [[1, 1]]
  );
});
