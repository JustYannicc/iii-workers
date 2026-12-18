import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { test } from "vitest";

import { busyTimeoutMs, openReader } from "../src/usage/history-schema.ts";

// Reads opened at once on a file whose WAL must be recovered fail with SQLITE_BUSY_RECOVERY
// unless each waits on the others' locks, as the writer does.
test("a history reader waits on locks as long as the writer and cannot write", ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(path.join(tmpdir(), "gateway-reader-"));
  onTestFinished(() => {
    rmSync(dir, { force: true, recursive: true });
  });
  const file = path.join(dir, "history.sqlite");
  const writer = new DatabaseSync(file);
  writer.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x INTEGER) STRICT");
  writer.close();

  const reader = openReader(DatabaseSync, file);
  onTestFinished(() => {
    reader.close();
  });
  assert.equal(
    reader.prepare("PRAGMA busy_timeout").get()?.timeout,
    busyTimeoutMs
  );
  assert.throws(() => {
    reader.exec("INSERT INTO t VALUES (1)");
  }, /readonly/u);
});
