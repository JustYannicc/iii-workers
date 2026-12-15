import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Redacted } from "effect";
import { test } from "vitest";

import { openHistory, pruneToSize, savePage } from "../src/usage/history-db.ts";
import type { HistoryEvent } from "../src/usage/history-db.ts";

test("the history file quota prunes and compacts the oldest event rows", (context) => {
  const directory = mkdtempSync(path.join(tmpdir(), "gateway-history-quota-"));
  context.onTestFinished(() => {
    rmSync(directory, { force: true, recursive: true });
  });
  const file = path.join(directory, "history.sqlite");
  const db = openHistory(
    DatabaseSync,
    file,
    Redacted.make(Buffer.alloc(32, 1))
  );
  try {
    const source = "fixture-source";
    const at = Date.parse("2025-03-01T12:00:00.000Z");
    db.prepare("INSERT INTO progress(source) VALUES (?)").run(source);
    db.prepare("INSERT INTO history_zone(source, time_zone) VALUES (?, ?)").run(
      source,
      "UTC"
    );
    const rows: HistoryEvent[] = Array.from({ length: 120 }, (_, index) => {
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

    const limited = pruneToSize(db, file, 300 * 1024, 1024 * 1024);
    const stored = Number(
      db.prepare("SELECT count(*) AS count FROM events").get()?.count
    );
    assert.ok(limited.rowsPruned > 0);
    assert.ok(limited.bytesBefore > limited.bytesAfter);
    assert.ok(limited.bytesAfter <= 300 * 1024);
    assert.ok(stored < rows.length);
  } finally {
    db.close();
  }
});
