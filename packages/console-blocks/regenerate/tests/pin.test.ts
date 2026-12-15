// registry-source/dashboardblocks/base is exactly the pinned commit's items: each one hashes to
// the git blob id dashboardblocks-pin.json records for it, and nothing else is there. The pin is
// written by pin.ts from the commit itself, so this proves the copy without the network; whether
// the pin matches the commit is checked when it moves, by `pnpm pin <commit>`, and by anyone
// against the public repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import {
  ITEMS_PATH,
  REPOSITORY,
  blobId,
  itemNames,
  items,
  readPin,
} from "../pin.ts";

const pinned = readPin();

test("the pin names the registry's public repository and a full commit sha", () => {
  assert.equal(pinned.repository, REPOSITORY);
  assert.equal(pinned.path, ITEMS_PATH);
  assert.match(pinned.commit, /^[0-9a-f]{40}$/u);
});

test("every item is the pinned commit's file, byte for byte", () => {
  const changed = Object.entries(pinned.files).filter(
    ([name, id]) => blobId(readFileSync(`${items}${name}`)) !== id
  );
  assert.deepEqual(changed, []);
});

test("the items are the pinned ones and nothing else", () => {
  assert.deepEqual(
    itemNames().toSorted(),
    Object.keys(pinned.files).toSorted()
  );
});

test("every pinned item is committed, none hidden by a .gitignore", () => {
  const tracked = new Set(
    execFileSync("git", ["ls-files", "-z", "--", "."], {
      cwd: items,
      encoding: "utf-8",
    })
      .split("\0")
      .filter((file) => file !== "")
  );
  assert.deepEqual(
    Object.keys(pinned.files).filter((name) => !tracked.has(name)),
    []
  );
});

test("a changed byte changes the blob id", () => {
  const [name = ""] = Object.keys(pinned.files);
  const bytes = readFileSync(`${items}${name}`);
  assert.notEqual(
    blobId(Buffer.concat([bytes, Buffer.from(" ")])),
    pinned.files[name]
  );
});
