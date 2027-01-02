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
  assert.equal(store.lastUpload("chatgpt", 1000), 50);
  const notKept = { files: 3, otherVersions: 2, toolTexts: 1 };
  assert.equal(store.status(["chatgpt"])[0]?.lastImport?.notKept, null);
  store.recordImport({
    at: 90,
    file: "b.zip",
    kept: 5,
    notKept,
    notRemoved: 6,
    skipped: 4,
    source: "chatgpt",
    uploadedAt: 70,
  });
  assert.equal(store.lastUpload("chatgpt", 1000), 70);
  assert.equal(store.lastUpload("claude", 1000), null);
  store.close();
  const again = openStore(location);
  assert.equal(again.lastUpload("chatgpt", 1000), 70);
  assert.deepEqual(again.status(["chatgpt"])[0]?.lastImport, {
    at: 90,
    file: "b.zip",
    kept: 5,
    notKept,
    notRemoved: 6,
    skipped: 4,
  });
  again.close();
});

test("a copy that could not be read whole goes in where there is none, and never replaces one", () => {
  const store = openStore(":memory:");
  const half = { ...chat("a", ""), incomplete: true, messages: [] };
  assert.deepEqual(store.put([half], 1500).added, ["a"]);
  // A whole copy replaces it, and stays when a later export cannot be read whole again.
  assert.deepEqual(store.put([chat("a", "whole")], 1500).changed, ["a"]);
  const later = store.put([half], 1500);
  assert.deepEqual(
    { changed: later.changed, kept: later.kept },
    { changed: [], kept: 1 }
  );
  const kept = store.conversation("chatgpt", "a");
  assert.ok(kept !== null);
  assert.equal([...store.messages(kept.key, 0, 10)][0]?.text, "whole");
  store.close();
});

/** A conversation of that many messages, whose export holds so many of other versions. */
const said = (count: number, otherVersions = 0): Conversation => ({
  ...chat("a", ""),
  messages: Array.from({ length: count }, (_, n) => ({
    createdAt: n,
    id: `m${n}`,
    role: "user" as const,
    text: `Message ${n}`,
  })),
  otherVersions,
});

test("a copy with fewer messages replaces the stored one only when its other versions say why", () => {
  const store = openStore(":memory:");
  store.put([said(4)], 1500);
  // Nothing says why, or not enough does.
  assert.equal(store.put([said(1)], 1500).kept, 1);
  assert.equal(store.put([said(1, 2)], 1500).kept, 1);
  assert.equal(store.status(["chatgpt"])[0]?.messages, 4);
  // An early question was edited: what followed it is in another version.
  assert.deepEqual(store.put([said(1, 3)], 1500).changed, ["a"]);
  assert.equal(store.status(["chatgpt"])[0]?.messages, 1);
  store.close();
});

test("an upload dated in the future is not the last one, however it was kept", () => {
  const store = openStore(":memory:");
  const imported = {
    file: "a.zip",
    kept: 0,
    notKept: { files: 0, otherVersions: 0, toolTexts: 0 },
    notRemoved: 0,
    skipped: 0,
    source: "chatgpt",
  };
  // Storage's clock was ahead: no upload is later than its import.
  store.recordImport({ ...imported, at: 100, uploadedAt: 9000 });
  assert.equal(store.lastUpload("chatgpt", 200), 100);
  // This one's was: the time says nothing.
  store.recordImport({ ...imported, at: 9000, uploadedAt: 9000 });
  store.noteUpload("chatgpt", 9000);
  assert.equal(store.lastUpload("chatgpt", 200), null);
  store.close();
});

test("an index emptied at a time still to come keeps no import out", () => {
  const store = openStore(":memory:");
  store.forgetAll("chatgpt", 100);
  assert.equal(store.wasEmptiedSince("chatgpt", 100, 200), true);
  assert.equal(store.wasEmptiedSince("chatgpt", 101, 200), false);
  // The clock was ahead when every source was emptied.
  store.forgetAll(null, 9000);
  assert.equal(store.wasEmptiedSince("chatgpt", 101, 200), false);
  store.close();
});

test("an older copy never replaces a newer one, as long as it is", () => {
  const store = openStore(":memory:");
  store.put([{ ...chat("a", "new"), updatedAt: 20 }], 1500);
  assert.equal(
    store.put([{ ...chat("a", "old"), updatedAt: 10 }], 1500).kept,
    1
  );
  const kept = store.conversation("chatgpt", "a");
  assert.ok(kept !== null);
  assert.equal([...store.messages(kept.key, 0, 10)][0]?.text, "new");
  store.close();
});
