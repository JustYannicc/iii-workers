import assert from "node:assert/strict";

import { test } from "vitest";

import { BLOCKS_EXAMPLE_ADDRESSES } from "./pinned-upstream.ts";
import { checked, ownWords } from "./public-files.ts";

test("check:public reads every file but the lockfile", () => {
  assert.equal(checked("workers/greeter/README.md"), true);
  assert.equal(
    checked("packages/console-blocks/src/generated/dashboardblocks/forms.tsx"),
    true
  );
  assert.equal(checked("pnpm-lock.yaml"), false);
  assert.equal(checked(""), false);
});

test("only third-party files held to their source have words of their own", () => {
  assert.deepEqual(ownWords("workers/greeter/README.md"), []);
  assert.deepEqual(ownWords("packages/ui-sdk-effect/tests/pin.test.ts"), []);
  assert.deepEqual(ownWords("packages/console-blocks/src/build.ts"), []);
  assert.deepEqual(
    ownWords("packages/console-blocks/registry-source/LICENSE.md"),
    []
  );
  assert.deepEqual(
    ownWords("packages/console-blocks/src/generated/dashboardblocks/forms.tsx"),
    BLOCKS_EXAMPLE_ADDRESSES
  );
  assert.deepEqual(
    ownWords(
      "packages/console-blocks/registry-source/dashboardblocks/base/forms-01.json"
    ),
    BLOCKS_EXAMPLE_ADDRESSES
  );
  assert.ok(
    ownWords("packages/ui-sdk-effect/upstream/packages/core/src/index.ts")
      .length > 0
  );
});
