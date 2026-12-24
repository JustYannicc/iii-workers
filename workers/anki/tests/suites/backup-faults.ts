// A backup never costs an old one that Anki keeps, whenever the bridge goes or a second one comes; an old one that cannot
// be removed stops nothing; and on another disk no half backup is seen. tests/backup_faults.py does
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

const Left = Schema.Struct({
  code: Schema.Int,
  half: Schema.Array(Schema.String),
  lost: Schema.Int,
  made: Schema.Int,
  unfinished: Schema.Int,
});
const Found = Schema.Struct({
  another_disk: Schema.Struct({ copied: Left, full: Left, killed: Left }),
  kills: Schema.Record(Schema.String, Schema.Int),
  listed_half: Left,
  second_bridge: Left,
  opened_next: Schema.Struct({ only_old: Schema.Boolean }),
  stuck: Schema.Struct({
    code: Schema.Int,
    lost: Schema.Int,
    made: Schema.Int,
    stays: Schema.Boolean,
  }),
});

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), "anki-backup-faults-"));
const [command, argv] = pythonCommand(machine().python, [
  "-I",
  here("../backup_faults.py"),
  here("../../python"),
  root,
]);
const found = Schema.decodeUnknownSync(Schema.fromJsonString(Found))(
  execFileSync(command, argv, { encoding: "utf-8" })
);

test("150 bridges that go while a backup is written cost no old backup and leave nothing", () => {
  assert.deepEqual(found.kills, {
    half: 0,
    left_behind: 0,
    runs: 150,
    runs_that_lost: 0,
    unfinished: 0,
  });
});

test("a bridge that goes while its folder is listed costs no old backup", () => {
  assert.deepEqual(found.listed_half, {
    code: 1,
    half: [],
    lost: 0,
    made: 0,
    unfinished: 0,
  });
});

test("a second bridge that opens the folder meanwhile costs neither the backup nor an old one", () => {
  assert.deepEqual(found.second_bridge, {
    code: 0,
    half: [],
    lost: 0,
    made: 1,
    unfinished: 0,
  });
});

test("an old backup that cannot be removed stays, the others go, and the backup is made", () => {
  assert.deepEqual(found.stuck, { code: 0, lost: 0, made: 1, stays: true });
});

test("a backup is copied whole to another disk", () => {
  assert.deepEqual(found.another_disk.copied, {
    code: 0,
    half: [],
    lost: 0,
    made: 1,
    unfinished: 0,
  });
});

test("another disk that is full fails the backup and keeps nothing of it", () => {
  assert.deepEqual(found.another_disk.full, {
    code: 1,
    half: [],
    lost: 0,
    made: 0,
    unfinished: 0,
  });
});

test("a copy to another disk that was killed is no backup, and goes when the collection is opened", () => {
  assert.deepEqual(found.another_disk.killed.half, []);
  assert.equal(found.another_disk.killed.unfinished, 1);
  assert.equal(found.another_disk.killed.lost, 0);
  assert.equal(found.opened_next.only_old, true);
});

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});
