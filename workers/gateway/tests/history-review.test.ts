import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { call } from "iii-effect";

import { historySync, usageOverview, usageSeries } from "../src/contracts.ts";
import {
  addUsageDays,
  shiftUsageDays,
  usageDay,
  usageDayStart,
} from "../src/usage/calendar.ts";
import { init } from "../src/usage/history-schema.ts";
import { historySource } from "../src/usage/history-sync.ts";
import { comparisonDelta } from "../ui/src/pool/summary-insights.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { tagOf } from "./harness.ts";
import { event, historyHarness, managerUrl } from "./history-fixtures.ts";

const hour = 3_600_000;
const iso = (at: number) => new Date(at).toISOString();
const sync = () => call(historySync, {});
const plain = (...parts: readonly (string | number)[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const assertAbsentFromHistory = (
  path: string,
  ...values: readonly string[]
) => {
  for (const file of [path, `${path}-wal`].filter(existsSync)) {
    const bytes = readFileSync(file);
    for (const value of values) {
      assert.equal(bytes.includes(value), false, `${value} reached SQLite`);
    }
  }
};

await test("the first import hashes private event and account identifiers before writing SQLite", async (context) => {
  const incoming = {
    ...event(1, FIXTURE_NOW - 60_000),
    auth_index: "imported-account@example.com",
    event_hash: "imported-event@example.com",
  };
  const plainId = `event-sha256:${createHash("sha256")
    .update(incoming.event_hash)
    .digest("hex")}`;
  const stub = historyHarness(context, { rows: [incoming] });
  assert.equal(await tagOf(stub.run(sync())), "Success");
  const db = new DatabaseSync(stub.path);
  try {
    const row = db.prepare("SELECT id, account FROM events").get();
    assert.match(String(row?.id), /^event:[0-9a-f]{64}$/u);
    assert.notEqual(String(row?.id).slice(6), plainId.slice(13));
    assert.match(String(row?.account), /^unknown:[0-9a-f]{64}$/u);
    assert.equal(
      db.prepare("SELECT account FROM days").get()?.account,
      row?.account
    );
    assertAbsentFromHistory(
      stub.path,
      incoming.event_hash,
      incoming.auth_index,
      incoming.account_snapshot
    );
    const repeated = await stub.run(call(historySync, { reconcile: false }));
    assert.ok(repeated._tag === "Success");
    assert.equal(repeated.success.rowsAdded, 0);
  } finally {
    db.close();
  }
});

await test("opening old history rekeys a snapshot and its event without reimporting either", async (context) => {
  const incoming = {
    ...event(1, FIXTURE_NOW - 60_000),
    auth_index: "",
    event_hash: "",
  };
  const stub = historyHarness(context, { rows: [incoming] });
  const oldAccount = `import:${plain(incoming.account_snapshot)}`;
  const oldEvent = `request:${plain(incoming.request_id, incoming.timestamp_ms, oldAccount)}`;
  const oldRefusal = plain("fixture-url", "fixture-ref", "fixture-admin-key");
  const source = historySource("main", managerUrl);
  {
    using db = new DatabaseSync(stub.path);
    db.exec(init);
    db.exec("ALTER TABLE progress ADD COLUMN refused TEXT");
    db.prepare("INSERT INTO progress (source, refused) VALUES (?, ?)").run(
      source,
      oldRefusal
    );
    db.prepare(
      `INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, 100, 20, 10, 0, 4, 120)`
    ).run(
      source,
      oldEvent,
      incoming.timestamp_ms,
      usageDay(incoming.timestamp_ms, "UTC"),
      Math.floor(incoming.timestamp_ms / hour) * hour,
      "claude",
      incoming.model,
      oldAccount
    );
  }

  const synced = await stub.run(sync());
  assert.ok(synced._tag === "Success");
  assert.equal(synced.success.rowsAdded, 0);
  using db = new DatabaseSync(stub.path);
  const stored = db.prepare("SELECT id, account FROM events").all();
  assert.equal(stored.length, 1);
  assert.match(String(stored[0]?.id), /^request-hmac:[a-f0-9]{64}$/u);
  assert.match(String(stored[0]?.account), /^import:[a-f0-9]{64}$/u);
  assert.notEqual(stored[0]?.account, oldAccount);
  assert.notEqual(stored[0]?.id, oldEvent);
  assert.equal(
    db.prepare("SELECT account FROM days").get()?.account,
    stored[0]?.account
  );
  assertAbsentFromHistory(
    stub.path,
    oldRefusal,
    oldAccount,
    oldEvent,
    incoming.account_snapshot
  );
});

await test("invalid imported names are hashed in SQLite and their usage appears under unknown names", async (context) => {
  const from = FIXTURE_NOW - hour;
  const privateNames = [
    "model-owner@example.com",
    "/fixture-model",
    "../fixture-model",
    "c:/fixture-model",
    "vendor/model/fixture",
    "sk-fixture-example",
    "ghp_fixture-example",
    "xox-fixture-example",
    "AKIAfixture-example",
    "vendor/sk-fixture-example",
    "0123456789abcdef01234567",
    "aB3dE6gH9jK2mN5pQ8rS1vX4",
    "bcdfghjklmnpqrstvwxyz23",
    `fixture-${"a".repeat(73)}`,
  ];
  const safeModels = [
    "vendor_2/model.name-1:latest",
    "claude-opus-5-5",
    "gpt-6-luna",
    "gemini-3.1-pro",
    "grok-4.7",
    "openai/gpt-6-astra",
  ];
  const rows = [...privateNames, ...safeModels].map((model, i) => ({
    ...event(i + 1, from + i),
    model,
    auth_provider_snapshot: privateNames[i] ?? "valid-provider",
  }));
  const stub = historyHarness(context, { rows });
  assert.equal(await tagOf(stub.run(sync())), "Success");
  const db = new DatabaseSync(stub.path);
  try {
    const stored = db
      .prepare("SELECT lab, model FROM events ORDER BY at")
      .all();
    assert.equal(stored.length, rows.length);
    for (const [i, row] of stored.slice(0, privateNames.length).entries()) {
      assert.match(String(row.model), /^#hmac:[0-9a-f]{64}$/u, privateNames[i]);
      assert.match(String(row.lab), /^#hmac:[0-9a-f]{64}$/u, privateNames[i]);
    }
    assert.equal(new Set(stored.map(({ model }) => model)).size, rows.length);
    assert.deepEqual(
      stored.slice(privateNames.length).map(({ lab, model }) => [lab, model]),
      safeModels.map((model) => ["valid-provider", model])
    );
    assertAbsentFromHistory(stub.path, ...privateNames);
  } finally {
    db.close();
  }
  const result = await stub.run(
    call(usageSeries, { from: iso(from), to: iso(from + hour) })
  );
  assert.ok(result._tag === "Success");
  const { groups } = result.success;
  assert.equal(groups.length, safeModels.length + 1);
  assert.equal(
    groups
      .find(({ provider, model: name }) => provider === null && name === null)
      ?.buckets.reduce((requests, bucket) => requests + bucket.requests, 0),
    privateNames.length
  );
  const shownModels = groups
    .filter(({ provider }) => provider === "valid-provider")
    .map(({ model }) => model);
  assert.deepEqual(new Set(shownModels), new Set(safeModels));
});

await test("a count failure releases the claim and keeps the oldest day after midnight", async (context) => {
  const today = usageDay(FIXTURE_NOW, "UTC");
  const now = usageDayStart(today, "UTC") + hour;
  const oldest = usageDayStart(addUsageDays(today, -4), "UTC");
  const rows = [event(1, oldest + hour)];
  const stub = historyHarness(context, { rows, reconcileDays: 2, now });
  assert.equal(await tagOf(stub.run(sync())), "Success");

  // Introduce the late event after forward sync has moved beyond its day.
  stub.time.now = usageDayStart(addUsageDays(today, 2), "UTC") + hour;
  assert.equal(
    await tagOf(stub.run(call(historySync, { reconcile: false }))),
    "Success"
  );
  const repairDay = usageDayStart(today, "UTC");
  rows.push(event(2, repairDay + hour));
  stub.control.failCountFrom = repairDay;
  assert.equal(await tagOf(stub.run(sync())), "Failure");
  assert.equal(stub.totals[0]?.from_ms, repairDay);

  stub.control.failCountFrom = undefined;
  stub.time.now = usageDayStart(addUsageDays(today, 3), "UTC") + hour;
  const resumed = await stub.run(sync());
  assert.ok(resumed._tag === "Success");
  assert.equal(resumed.success.rowsAdded, 1);
  assert.equal(stub.totals[1]?.from_ms, repairDay);
});

await test("a reconciliation resumes the saved cursor after its per-run request budget", async (context) => {
  const today = usageDay(FIXTURE_NOW, "UTC");
  const oldDay = usageDayStart(addUsageDays(today, -3), "UTC");
  const rows = [event(1, oldDay + hour)];
  const stub = historyHarness(context, { rows, pageSize: 1, reconcileDays: 4 });
  assert.equal(await tagOf(stub.run(sync())), "Success");
  rows.push(
    ...Array.from({ length: 45 }, (_, index) =>
      event(index + 2, oldDay + 2 * hour + index)
    )
  );
  const partial = await stub.run(sync());
  assert.ok(partial._tag === "Success");
  assert.ok(partial.success.rowsAdded < 45);
  const prior = stub.requests.at(-1);
  assert.equal(prior?.from_ms, oldDay);
  const after = stub.requests.length;

  const complete = await stub.run(sync());
  assert.ok(complete._tag === "Success");
  assert.equal(partial.success.rowsAdded + complete.success.rowsAdded, 45);
  const resumed = stub.requests
    .slice(after)
    .find(({ from_ms }) => from_ms === oldDay);
  assert.ok(resumed?.include.events_page.before_id !== undefined);
  assert.ok(
    resumed.include.events_page.before_id <
      (prior?.include.events_page.before_id ?? 0)
  );
});

const testClockChange = async ({
  season,
  from,
  end,
  hours,
}: {
  season: string;
  from: string;
  end: string;
  hours: number;
}) => {
  await test(`steady hourly usage has zero delta across ${season} DST with an import watermark`, async (context) => {
    const current = Date.parse(from);
    const watermark = Date.parse(end);
    const prior = shiftUsageDays(current, -7, "America/New_York");
    const rows = Array.from({ length: 15 * 24 }, (_, index) =>
      event(index + 1, prior + index * hour)
    );
    const stub = historyHarness(context, {
      rows,
      timeZone: "America/New_York",
    });
    assert.equal(await tagOf(stub.run(sync())), "Success");
    const db = new DatabaseSync(stub.path);
    try {
      db.prepare("UPDATE progress SET covered_to = ?").run(watermark);
    } finally {
      db.close();
    }
    const result = await stub.run(
      call(usageOverview, { from, to: iso(watermark + 2 * hour) })
    );
    assert.ok(result._tag === "Success");
    assert.equal(result.success.comparisonComplete, true);
    assert.equal(result.success.comparison?.currentMs, hours * hour);
    assert.equal(result.success.comparison?.previousMs, 156 * hour);
    assert.equal(comparisonDelta(result.success, "requests"), 0);
  });
};

await testClockChange({
  season: "spring",
  from: "2025-03-04T05:00:00Z",
  end: "2025-03-10T16:00:00Z",
  hours: 155,
});
await testClockChange({
  season: "autumn",
  from: "2025-10-28T04:00:00Z",
  end: "2025-11-03T17:00:00Z",
  hours: 157,
});

await test("the repeated New York 01:30 compares against one elapsed hour on the previous day", async (context) => {
  const from = "2025-11-02T01:30:00-04:00";
  const to = "2025-11-02T01:30:00-05:00";
  const prior = "2025-11-01T05:30:00.000Z";
  const stub = historyHarness(context, {
    timeZone: "America/New_York",
    rows: [event(1, Date.parse(prior)), event(2, Date.parse(from))],
  });
  assert.equal(await tagOf(stub.run(sync())), "Success");

  const result = await stub.run(call(usageOverview, { from, to }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.comparisonComplete, true);
  assert.deepEqual(result.success.previous, {
    from: prior,
    to: iso(Date.parse(prior) + hour),
  });
  assert.equal(result.success.comparison?.currentMs, hour);
  assert.equal(result.success.comparison?.previousMs, hour);
  assert.equal(comparisonDelta(result.success, "requests"), 0);
});
