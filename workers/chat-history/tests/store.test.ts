import assert from "node:assert/strict";
import { test } from "node:test";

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

await test("a replaced passage never takes the id of the one it replaced", () => {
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

await test("a renamed conversation's passages lead with the new title and are embedded again", () => {
  const store = openStore(":memory:");
  store.put([{ ...chat("a", "the body 🦊"), title: "Old 🦊 title" }], 1500);
  store.setVectors("m", "/", [
    { rowid: store.pending(null, 1)[0]?.rowid ?? 0, vector: [1, 0] },
  ]);
  assert.equal(store.remaining(), 0);
  const [stored] = store.list(
    { after: null, before: null, sources: null },
    0,
    1
  ).rows;
  assert.ok(stored !== undefined);
  store.retitle(stored.key, "New 🐙 title");
  const [passage] = store.pending("m", 10);
  assert.ok(passage !== undefined);
  assert.equal(passage.text, "New 🐙 title\nuser: the body 🦊");
  assert.equal(store.remaining(), 1);
  store.close();
});
