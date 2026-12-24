// A preview or a dry run counts on a copy of the collection where Anki has to try the change. The
// person's last answer can still be taken back after it, and Anki does not take the collection for
// changed, which would make it sync.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, test } from "vitest";

import { undisturbed } from "../device.ts";

const root = mkdtempSync(path.join(tmpdir(), "anki-undisturbed-"));
const { found, owed, refused } = undisturbed(path.join(root, "collection"));

const AS_IT_WAS = {
  answered: true,
  closed_as_written: true,
  left_nothing: true,
  locked: true,
  unchanged: true,
  undone: true,
  write_wrote: true,
  wrote: false,
};

test("every preview and dry run on a copy is gone through", () => {
  assert.equal(Object.keys(found).length, 15);
});

for (const [op, was] of Object.entries(found)) {
  test(`${op} leaves the collection and its undo as they were`, () => {
    // Nothing syncs here, so there is no copy of a server's to take; and what switching FSRS on
    // would lose is left to the function that asks.
    const answered = !["fsrs.set", "sync.full-download.preview"].includes(op);
    assert.deepEqual(was, { ...AS_IT_WAS, answered });
  });
}

test("each refusal says why: a full sync, also with sync switched off since, or that another function asks", () => {
  assert.deepEqual(refused, {
    "fsrs.set": "AsksFirst",
    "note-types.delete.preview": "WouldForceFullSync",
    "notes.change-type.preview": "WouldForceFullSync",
  });
});

test("while a full sync is owed, a preview is refused as the change is, but for the one that says what it would lose", () => {
  const { "sync.full-download.preview": full, ...others } = owed;
  // Nothing syncs here, so there is no copy of a server's to take.
  assert.equal(full, "NotSetUp");
  assert.equal(Object.keys(others).length, 11);
  for (const [op, why] of Object.entries(others)) {
    assert.equal(why, "FullSyncRequired", op);
  }
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});
