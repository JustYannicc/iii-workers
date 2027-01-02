import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { Redacted } from "effect";
import { test } from "vitest";

import {
  adoptZone,
  markAttempt,
  openHistory,
  progressOf,
  savePage,
} from "../src/usage/history-db.ts";
import { pruneBatch, rebucketBatch } from "../src/usage/history-maintenance.ts";
import { countEvents } from "../src/usage/history-reconcile-db.ts";
import { init } from "../src/usage/history-schema.ts";
import { readCoverage, readStatus } from "../src/usage/history-status.ts";
import { addUtcDays } from "../src/usage/history-utc-days.ts";
import { normalizeManagerEvent } from "../src/usage/manager-event.ts";
import { saveOwn } from "../src/usage/own-history.ts";
import { event, historyHarness } from "./history-fixtures.ts";
import { assertTotals } from "./history-totals.ts";

const key = Redacted.make(Buffer.alloc(32, 1));
const source = "fixture-source";
const at = Date.parse("2026-03-01T01:00:00Z");
const recording = { source, run: "first", zone: "UTC" };

const previousInsert = (db: DatabaseSync, id: string, when: number) => {
  db.prepare(
    "INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, 100, 20, 10, 0, 4, 120)"
  ).run(
    source,
    id,
    when,
    new Date(when).toISOString().slice(0, 10),
    Math.floor(when / 3_600_000) * 3_600_000,
    "codex",
    "gpt-example",
    ""
  );
};

test("the first write upgrades an import file once and earlier writers still maintain its totals", (ctx) => {
  const { path } = historyHarness(ctx, { adminKey: null, rows: [] });
  {
    using db = new DatabaseSync(path);
    db.exec(init);
    db.exec("PRAGMA user_version = 2");
    addUtcDays(db);
    adoptZone(db, source, "UTC");
    markAttempt(db, source, at);
    previousInsert(db, "event:one", at - 50);
    db.prepare("UPDATE progress SET started = ?, covered_to = ?").run(
      at - 50,
      at
    );
    assert.equal(readStatus(db, source, "UTC").importedRows, 1);
    assert.deepEqual(readCoverage(db, source), [{ from: at - 50, to: at }]);
    db.exec("CREATE INDEX events_account_time ON events(account, at)");
  }
  {
    using db = openHistory(DatabaseSync, path, key);
    assertTotals(db, source);
    assert.equal(
      db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE name = 'events_account_time'"
        )
        .get(),
      undefined
    );
    const own = {
      ...normalizeManagerEvent(key, event(1, at)),
      account: "",
      lab: "codex",
      id: "gateway-ws:one",
    };
    saveOwn(db, recording, [own], at + 1);
    assertTotals(db, source);
  }
  {
    using db = new DatabaseSync(path);
    db.exec(init);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 2);
    previousInsert(db, "event:two", at + 10);
    assertTotals(db, source);
    db.prepare("DELETE FROM events WHERE source = ? AND at < ?").run(
      source,
      at
    );
    assertTotals(db, source);
    db.prepare("DELETE FROM events WHERE source = ? AND at <= ?").run(
      source,
      at
    );
    assertTotals(db, source);
  }
  using reopened = openHistory(DatabaseSync, path, key);
  assertTotals(reopened, source);
});

test("calendar changes move requests between months and imports can age out and resume", () => {
  using db = openHistory(DatabaseSync, ":memory:", key);
  adoptZone(db, source, "UTC");
  markAttempt(db, source, at);
  const original = normalizeManagerEvent(key, event(1, at - 1));
  const run = { from: at - 1, to: at + 10, position: null };
  savePage(db, source, run, [original], null, at);
  const own = {
    ...original,
    at,
    account: "",
    lab: "codex",
    id: "gateway-ws:one",
  };
  saveOwn(db, recording, [own, { ...own, id: "gateway-ws:two" }], at + 1);
  assertTotals(db, source);
  const zone = "America/New_York";
  assert.equal(rebucketBatch(db, source, zone), true);
  assert.equal(rebucketBatch(db, source, zone), false);
  assertTotals(db, source);
  assert.deepEqual(readStatus(db, source, zone).rowsByMonth, [
    { month: "2026-02", rows: 3 },
  ]);
  pruneBatch(db, source, at);
  assertTotals(db, source);
  assert.equal(progressOf(db, source)?.started, null);
  assert.equal(countEvents(db, source, run), 0);
  savePage(db, source, run, [{ ...original, at: at + 5 }], null, at + 10);
  assertTotals(db, source);
  assert.equal(progressOf(db, source)?.started, at + 5);
  assert.equal(countEvents(db, source, run), 1);
});
