import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Redacted } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import { historyStatus, historySync } from "../src/history-contract.ts";
import {
  beginRun,
  markAttempt,
  openHistory,
  progressOf,
  pruneToSize,
  savePage,
  usedBytes,
} from "../src/usage/history-db.ts";
import type { HistoryEvent } from "../src/usage/history-db.ts";
import {
  newHistoryQuotaSummary,
  pruneHistoryToSize,
} from "../src/usage/history-quota.ts";
import { openReader } from "../src/usage/history-schema.ts";
import { FIXTURE_NOW } from "./fixtures.ts";
import { event, historyHarness } from "./history-fixtures.ts";

/** A history file of its own with that many rows. Their model's name of 4 kB is in each table by day too. */
const filled = (context: TestContext, count: number) => {
  const directory = mkdtempSync(path.join(tmpdir(), "gateway-history-quota-"));
  const file = path.join(directory, "history.sqlite");
  const db = openHistory(
    DatabaseSync,
    file,
    Redacted.make(Buffer.alloc(32, 1))
  );
  context.onTestFinished(() => {
    db.close();
    rmSync(directory, { force: true, recursive: true });
  });
  const source = "fixture-source";
  const at = Date.parse("2025-03-01T12:00:00.000Z");
  db.prepare("INSERT INTO progress(source) VALUES (?)").run(source);
  db.prepare("INSERT INTO history_zone(source, time_zone) VALUES (?, ?)").run(
    source,
    "UTC"
  );
  const rows: HistoryEvent[] = Array.from({ length: count }, (_, index) => {
    const timestamp = at + index;
    return {
      id: `event:${index}`,
      at: timestamp,
      hour: Math.floor(timestamp / 3_600_000) * 3_600_000,
      lab: "fixture-provider",
      model: `${index.toString().padStart(4, "0")}-${"m".repeat(4000)}`,
      account: "fixture-account",
      status: null,
      failed: false,
      tokens: [1, 2, 3, 4, 5, 15],
      known: 1,
    };
  });
  savePage(
    db,
    source,
    { from: at - 1, to: at + rows.length + 1, position: null },
    rows,
    null,
    at + rows.length
  );
  const stored = () =>
    Number(db.prepare("SELECT count(*) AS count FROM events").get()?.count);
  return { db, file, source, stored };
};

const TARGET = 300 * 1024;
const MAX = 1024 * 1024;

test("a history in memory leaves no file of that name behind", () => {
  const key = Redacted.make(Buffer.alloc(32, 1));
  openHistory(DatabaseSync, ":memory:", key).close();
  assert.ok(!existsSync(":memory:"));
});

test("the history file quota prunes and compacts the oldest event rows", (context) => {
  const { db, file, source, stored } = filled(context, 120);
  const start = progressOf(db, source)?.started ?? 0;
  const limited = pruneToSize(db, file, TARGET, MAX);
  assert.ok(limited.rowsPruned > 0);
  // The time before the oldest row left is no longer known.
  assert.equal(progressOf(db, source)?.started, start + limited.rowsPruned);
  assert.ok(limited.bytesBefore > limited.bytesAfter);
  // With room to spare: the next rows do not push it over again at once.
  assert.ok(limited.bytesAfter <= TARGET * 0.85);
  assert.equal(stored(), 120 - limited.rowsPruned);
});

test("the limit waits while a source is being fetched, and takes no row of any source", (context) => {
  const { db, file, source, stored } = filled(context, 120);
  db.exec(
    `INSERT INTO events SELECT 'fetched', id, at, day, hour, lab, model, account, failed, status,
      known, input, output, cache_read, cache_write, reasoning, total FROM events`
  );
  markAttempt(db, "fetched", 1);
  beginRun(db, "fetched", { from: 1, position: null, to: 2 });
  const during = pruneToSize(db, file, TARGET, MAX, ["fetched"]);
  assert.equal(during.rowsPruned, 0);
  assert.ok(during.bytesAfter > TARGET);
  assert.equal(stored(), 240);
  // A source with a key is imported by the gateway itself, which goes on making room.
  beginRun(db, source, { from: 1, position: null, to: 2 });
  db.exec("UPDATE progress SET range_to = NULL WHERE source = 'fetched'");
  const after = pruneToSize(db, file, TARGET, MAX, ["fetched"]);
  assert.ok(after.rowsPruned > 0);
  assert.ok(after.bytesAfter <= TARGET);
});

test("the space of rows already deleted is given back before another row goes", (context) => {
  const { db, file, stored } = filled(context, 120);
  db.exec("DELETE FROM events WHERE CAST(substr(id, 7) AS INTEGER) >= 6");
  assert.equal(stored(), 6);
  // Nor does that space count as full before it is given back.
  const { bytesAfter } = pruneToSize(db, file, 10 * MAX, 10 * MAX);
  assert.ok(usedBytes(db, file) < bytesAfter);
  const limited = pruneToSize(db, file, TARGET, MAX);
  assert.equal(limited.rowsPruned, 0);
  assert.ok(limited.bytesAfter <= TARGET);
  assert.equal(stored(), 6);
});

test("a file that cannot be compacted loses no row, however often it is tried", (context) => {
  const { db, file, stored } = filled(context, 120);
  db.exec("PRAGMA busy_timeout = 1");
  const reader = openReader(DatabaseSync, file);
  reader.exec("BEGIN");
  reader.prepare("SELECT count(*) FROM events").get();
  const sizes = [1, 2, 3].map(() => {
    const held = pruneToSize(db, file, TARGET, MAX);
    assert.match(held.unfinished ?? "", /while another program uses it/u);
    assert.equal(held.rowsPruned, 0);
    assert.equal(stored(), 120);
    return held.bytesAfter;
  });
  // Nor does each try leave another copy of the file behind.
  assert.equal(sizes.at(-1), sizes[1]);
  reader.close();
  assert.ok(pruneToSize(db, file, TARGET, MAX).bytesAfter <= TARGET);
});

test("a file another program has locked loses no row either, and says so", (context) => {
  const { db, file, stored } = filled(context, 120);
  db.exec("PRAGMA busy_timeout = 1");
  const writer = new DatabaseSync(file);
  writer.exec("BEGIN IMMEDIATE");
  const locked = pruneToSize(db, file, TARGET, MAX);
  assert.match(locked.unfinished ?? "", /while another program uses it/u);
  assert.equal(stored(), 120);
  writer.close();
});

test("a sync that stops before its first import, for want of room, says so in the status", async (context) => {
  // Far less than an empty history takes.
  const { run } = historyHarness(context, {
    maxFileBytes: 1024,
    rows: [event(1, FIXTURE_NOW - 60_000)],
  });
  const refused = await run(call(historySync, {}));
  assert.equal(refused._tag, "Failure");
  const status = await run(call(historyStatus, {}));
  assert.ok(status._tag === "Success");
  assert.match(status.success.lastError ?? "", /cannot fit/u);
});

test("rows pruned before a run is cut off are counted for the warning", async () => {
  const summary = newHistoryQuotaSummary();
  const db = await Effect.runPromise(
    pruneHistoryToSize(
      () =>
        Effect.succeed({
          bytesAfter: 90,
          bytesBefore: 100,
          rowsPruned: 7,
          unfinished: "held",
        }),
      50,
      60,
      [],
      summary
    ).pipe(Effect.flip)
  );
  assert.equal(db.message, "held");
  assert.deepEqual(summary, {
    bytesAfter: 90,
    bytesBefore: 100,
    rowsPruned: 7,
  });
});
