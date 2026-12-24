// While the worker has the collection open, no other program writes to it, also after Anki's backup,
// and what the worker wrote is there after it was killed. tests/locked.py does it, on Anki's own
// library and a collection made for it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { afterAll, test } from "vitest";

import { machine, pythonCommand } from "../../src/machine.ts";

const Found = Schema.Struct({
  asked_again: Schema.Boolean,
  asked_for: Schema.Struct({ created: Schema.Boolean, other: Schema.String }),
  backups_after_first_write: Schema.Int,
  first_write: Schema.String,
  first_write_after_kill: Schema.String,
  left_behind: Schema.Array(Schema.String),
  notes_after_kill: Schema.Int,
  notes_in_backup: Schema.Int,
  opened: Schema.String,
  others: Schema.Record(Schema.String, Schema.String),
});

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), "anki-locked-"));
const [command, argv] = pythonCommand(machine().python, [
  "-I",
  here("../locked.py"),
  here("../../python/run.py"),
  root,
]);
const found = Schema.decodeUnknownSync(Schema.fromJsonString(Found))(
  execFileSync(command, argv, { encoding: "utf-8" })
);

const KEPT_OUT = "database is locked";

test("another program cannot write to the open collection, before and after the first write", () => {
  assert.equal(found.opened, KEPT_OUT);
  assert.equal(found.first_write, KEPT_OUT);
  assert.equal(found.first_write_after_kill, KEPT_OUT);
});

test("everything written is there after the bridge was killed right behind a write", () => {
  assert.equal(found.notes_after_kill, 28);
});

test("the backup before the first write is made, and Anki restores it with all it should hold", () => {
  assert.equal(found.backups_after_first_write, 1);
  assert.equal(found.notes_in_backup, 28);
  assert.deepEqual(found.left_behind, []);
});

test("a backup asked for keeps others out too, and none is made when nothing changed", () => {
  assert.deepEqual(found.asked_for, { created: true, other: KEPT_OUT });
  assert.equal(found.asked_again, false);
});

for (const [name, other] of Object.entries(found.others)) {
  test(`${name} keeps other programs out`, () => {
    assert.equal(other, KEPT_OUT);
  });
}

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});
