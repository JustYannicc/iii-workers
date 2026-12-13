// upstream/ is exactly the pinned commit's files: each one hashes to the git blob id pin.json
// records for it, and nothing else is there. pin.json is written by scripts/pin.ts from the commit
// itself (`git ls-tree`), so this proves the copy without the network. Whether pin.json matches
// the commit is checked when the pin moves: the script fetches the commit and writes it again,
// and `git diff pin.json` is empty unless the commit is another.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  PATHS,
  blobId,
  readPin,
  upstreamDir,
  vendoredFiles,
} from "../scripts/vendored.ts";

const pin = readPin();

// What git tracks of upstream/: a pinned file on disk that a .gitignore hides (a `build/` folder)
// would pass every check above here and be missing from a checkout.
const tracked = new Set(
  execFileSync("git", ["ls-files", "-z", "--", "."], {
    cwd: upstreamDir,
    encoding: "utf-8",
  })
    .split("\0")
    .filter((file) => file !== "")
);

await test("the pin names a full commit sha", () => {
  assert.match(pin.commit, /^[0-9a-f]{40}$/u);
});

await test("every pinned file is in upstream/, byte for byte", () => {
  const changed = Object.entries(pin.files).filter(
    ([file, id]) => blobId(readFileSync(path.join(upstreamDir, file))) !== id
  );
  assert.deepEqual(changed, []);
});

await test("upstream/ holds the pinned files and nothing else", () => {
  assert.deepEqual(
    vendoredFiles().toSorted(),
    Object.keys(pin.files).toSorted()
  );
});

await test("every pinned file is under one of the copied paths", () => {
  const outside = Object.keys(pin.files).filter(
    (file) =>
      !PATHS.some((wanted) => file === wanted || file.startsWith(`${wanted}/`))
  );
  assert.deepEqual(outside, []);
});

await test("every pinned file is committed, none hidden by a .gitignore", () => {
  const untracked = Object.keys(pin.files).filter((file) => !tracked.has(file));
  assert.deepEqual(untracked, []);
});
