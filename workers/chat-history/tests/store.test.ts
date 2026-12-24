import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { test } from "vitest";

import type { Conversation } from "../src/history.ts";
import { openStore } from "../src/store.ts";

const chat = (id: string, text: string): Conversation => ({
  archived: false,
  createdAt: 1,
  id,
  messages: [{ createdAt: 1, id: `${id}-m`, role: "user", text }],
  source: "chatgpt",
  title: id,
  updatedAt: 2,
  url: null,
});

test("a replaced passage never takes the id of the one it replaced", () => {
  const store = openStore(":memory:");
  store.put([chat("a", "first"), chat("b", "second")], 1500);
  const [before] = store.pending(null, 10).toReversed();
  store.put([chat("a", "first"), chat("b", "changed")], 1500);
  const [after] = store.pending(null, 10).toReversed();
  assert.ok(before !== undefined && after !== undefined);
  assert.ok(after.rowid > before.rowid);
  // A vector made for the old passage lands nowhere.
  store.setVectors("m", "/", [{ rowid: before.rowid, vector: [1, 0] }]);
  assert.equal(store.coverage("m").embedded, 0);
  store.close();
});

test("when the last export was uploaded is kept, also in an index made before it was", () => {
  const location = path.join(
    mkdtempSync(path.join(tmpdir(), "chat-history-")),
    "index.sqlite"
  );
  const earlier = new DatabaseSync(location);
  earlier.exec(
    "CREATE TABLE imports (source TEXT PRIMARY KEY, at INTEGER NOT NULL, file TEXT NOT NULL) STRICT; INSERT INTO imports VALUES ('chatgpt', 50, 'a.zip');"
  );
  earlier.close();
  const store = openStore(location);
  // Not known then: when it was imported stands in for it.
  assert.equal(store.lastUpload("chatgpt"), 50);
  store.recordImport("chatgpt", "b.zip", 90, 70);
  assert.equal(store.lastUpload("chatgpt"), 70);
  assert.equal(store.lastUpload("claude"), null);
  store.close();
  const again = openStore(location);
  assert.equal(again.lastUpload("chatgpt"), 70);
  again.close();
});
