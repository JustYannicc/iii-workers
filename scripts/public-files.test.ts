import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import { PINNED_EXCEPTIONS } from "./pinned-upstream.ts";
import { checked, exceptions } from "./public-files.ts";
import { flaggedLines } from "./public-patterns.ts";
import type { Exception } from "./public-rule.ts";

test("check:public reads every file but the lockfile", () => {
  assert.equal(checked("workers/greeter/README.md"), true);
  assert.equal(
    checked("packages/console-blocks/src/generated/dashboardblocks/forms.tsx"),
    true
  );
  assert.equal(checked("pnpm-lock.yaml"), false);
  assert.equal(checked(""), false);
});

test("only the files listed by name have exceptions, and only their own", () => {
  for (const file of [
    "workers/greeter/README.md",
    "packages/ui-sdk-effect/tests/pin.test.ts",
    "packages/console-blocks/src/build.ts",
    "packages/console-blocks/registry-source/LICENSE.md",
    "packages/console-blocks/registry-source/dashboardblocks/base/forms-03.json",
    "packages/console-blocks/src/generated/dashboardblocks/forms/forms-03.tsx",
    "packages/ui-sdk-effect/upstream/packages/core/src/index.ts",
    "toString",
  ]) {
    assert.deepEqual(exceptions(file), [], file);
  }
  for (const [file, listed] of Object.entries(PINNED_EXCEPTIONS)) {
    assert.deepEqual(exceptions(file), listed, file);
  }
});

const key = ({ why, word }: Exception) => `${why}\u0000${word}`;

test("every listed exception is found, whole, in exactly the file it is listed for", () => {
  for (const [file, listed] of Object.entries(PINNED_EXCEPTIONS)) {
    const used = new Set<string>();
    const lines = readFileSync(file, "utf-8").split(/\n|\0/u);
    const flagged = flaggedLines(
      { exceptions: listed, lines, name: file, text: false },
      [],
      () => false,
      (exception) => {
        used.add(key(exception));
      }
    );
    assert.deepEqual(flagged, [], file);
    assert.deepEqual(
      [...used].toSorted(),
      listed.map(key).toSorted(),
      `${file} lists an exception it does not hold`
    );
  }
});

test("a word that holds a listed one, in the file it is listed for, still fails", () => {
  // Built, so this file holds no address or name for the check to find.
  const cases = [
    {
      file: "packages/console-blocks/src/generated/dashboardblocks/forms/forms-01.tsx",
      line: `email: '${["samara", "acme.com"].join("@")}'`,
    },
    {
      file: "packages/console-blocks/src/generated/dashboardblocks/forms/forms-01.tsx",
      line: `email: '${["amara", "acme.com.au"].join("@")}'`,
    },
    {
      file: "packages/ui-sdk-effect/upstream/packages/core/src/components/dialog/dialog-parts.ts",
      line: `host: "${["prod-api", "internal"].join(".")}"`,
    },
  ];
  for (const { file, line } of cases) {
    assert.equal(
      flaggedLines({
        exceptions: exceptions(file),
        lines: [line],
        name: file,
        text: false,
      }).length,
      1,
      line
    );
  }
});
