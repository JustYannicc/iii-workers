// The process that makes a backup ends when the bridge is gone, and leaves nothing half made; the
// backups Anki removes when it makes one are the ones it always removed. tests/backup_ends.py does
// it, on Anki's own library and a collection made for it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Schema } from "effect";
import { afterAll, test } from "vitest";

import { machine, pythonCommand } from "../../src/machine.ts";

const Names = Schema.Array(Schema.String);
const Found = Schema.Struct({
  folder_after: Schema.Boolean,
  killed: Schema.Record(
    Schema.String,
    Schema.Struct({ half: Names, left_behind: Names, opened: Schema.Boolean })
  ),
  late: Schema.Struct({ backups: Names, folder: Schema.Boolean }),
  rotation: Schema.Struct({
    made: Schema.Array(Schema.Int),
    removed: Schema.Int,
    same: Schema.Boolean,
    untouched: Schema.Boolean,
  }),
});

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), "anki-backup-ends-"));
const [command, argv] = pythonCommand(machine().python, [
  "-I",
  here("../backup_ends.py"),
  here("../../python"),
  root,
]);
const found = Schema.decodeUnknownSync(Schema.fromJsonString(Found))(
  execFileSync(command, argv, { encoding: "utf-8" })
);

test("a backup whose bridge is gone already is not made, and its folder is removed", () => {
  assert.deepEqual(found.late, { backups: [], folder: false });
});

test("a bridge is killed at each stage of a backup", () => {
  assert.deepEqual(Object.keys(found.killed), [
    "started",
    "copying",
    "writing",
  ]);
});

for (const [stage, left] of Object.entries(found.killed)) {
  test(`a bridge killed when the backup is ${stage} leaves no copy and no half backup`, () => {
    assert.deepEqual(left, { half: [], left_behind: [], opened: true });
  });
}

test("the process removes its folder itself when the backup is made", () => {
  assert.equal(found.folder_after, false);
});

test("old backups go as Anki removes them itself, and the others stay as they were", () => {
  assert.ok(found.rotation.removed > 0);
  assert.deepEqual(found.rotation.made, [1, 1]);
  assert.equal(found.rotation.same, true);
  assert.equal(found.rotation.untouched, true);
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});
