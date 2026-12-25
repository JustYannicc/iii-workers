import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { test } from "vitest";
import { parse } from "yaml";

import { RELEASE_PATHS, touchesRelease } from "./release-paths.ts";
import { importsOf } from "./source-tree.ts";

test("a change to what the release holds is rehearsed at landing, a worker's tests are not", () => {
  assert.equal(touchesRelease(["workers/pools/src/index.ts"]), true);
  assert.equal(
    touchesRelease(["docs/x.md", "packages/iii-effect-adapters/src/pool-a.ts"]),
    true
  );
  assert.equal(touchesRelease(["workers/pools/tests/a.test.ts"]), false);
  assert.equal(touchesRelease(["workers/todoist/src/index.ts"]), false);
  assert.equal(touchesRelease([]), false);
});

test("every path that rehearses the release on a pull request does at landing too", () => {
  const { on } = Schema.decodeUnknownSync(
    Schema.Struct({
      on: Schema.Struct({
        pull_request: Schema.Struct({ paths: Schema.Array(Schema.String) }),
      }),
    })
  )(parse(readFileSync(".github/workflows/release-linux.yml", "utf-8")));
  assert.ok(on.pull_request.paths.length > 0);
  for (const each of on.pull_request.paths) {
    assert.ok(RELEASE_PATHS.includes(each), each);
  }
});

/** `file` and every script it loads, itself or through another. */
const loadedBy = (file: string, seen = new Set<string>()): Set<string> => {
  if (seen.has(file)) {
    return seen;
  }
  seen.add(file);
  for (const found of importsOf(readFileSync(file, "utf-8"), file)) {
    if (!found.dynamic && !found.typeOnly && found.specifier.startsWith("./")) {
      loadedBy(path.join(path.dirname(file), found.specifier), seen);
    }
  }
  return seen;
};

test("every script that packs the release's workers is one of its paths", () => {
  const packer = [...loadedBy("scripts/pack-worker.ts")];
  assert.ok(packer.includes("scripts/tarball.ts"));
  assert.deepEqual(
    packer.filter((file) => !touchesRelease([file])),
    []
  );
});
