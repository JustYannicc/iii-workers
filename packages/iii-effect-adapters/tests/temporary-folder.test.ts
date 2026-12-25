import { mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { temporaryFolder } from "./support/temporary-folder.ts";

/** The number of no process: above what any system gives out. */
const ended = 2_147_483_647;

const parent = temporaryFolder("temporary-folder-test");

const changedHoursAgo = (name: string, hours: number) => {
  const changed = new Date(Date.now() - hours * 3_600_000);
  utimesSync(path.join(parent(), name), changed, changed);
};

const folder = (name: string, hoursAgo: number) => {
  mkdirSync(path.join(parent(), name));
  writeFileSync(path.join(parent(), name, "test.db"), "");
  changedHoursAgo(name, hoursAgo);
};

describe("a folder for a test file", () => {
  const first = temporaryFolder("sql-client", parent);
  const second = temporaryFolder("sql-client", parent);

  test("is made on first use, once what killed runs left under its name is cleared", () => {
    expect(readdirSync(parent())).toEqual([]);
    const own = path.basename(first());
    expect(first()).toBe(path.join(parent(), own));

    const leftByKilledRun = own.replace(`-${process.pid}-`, `-${ended}-`);
    folder(leftByKilledRun, 2);
    const kept = [
      `other-${ended}-aaaaaa`,
      `sql-client-${ended}-bbbbbb`,
      `sql-client-${process.ppid}-cccccc`,
      "sql-client-dddddd",
      `sql-client-${ended}-eeeeee`,
    ];
    folder(`other-${ended}-aaaaaa`, 2);
    folder(`sql-client-${ended}-bbbbbb`, 0.5);
    folder(`sql-client-${process.ppid}-cccccc`, 2);
    folder("sql-client-dddddd", 2);
    writeFileSync(path.join(parent(), `sql-client-${ended}-eeeeee`), "a file");
    changedHoursAgo(`sql-client-${ended}-eeeeee`, 2);

    const next = path.basename(second());
    expect(readdirSync(parent()).toSorted()).toEqual(
      [...kept, own, next].toSorted()
    );
  });
});

test("the folder is gone after the last test that could use it", () => {
  const own = `sql-client-${process.pid}-`;
  expect(readdirSync(parent()).filter((name) => name.startsWith(own))).toEqual(
    []
  );
});
