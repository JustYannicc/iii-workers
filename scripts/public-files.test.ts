import assert from "node:assert/strict";

import { test } from "vitest";

import { checked } from "./public-files.ts";

test("check:public reads every file but the lockfile and the pinned third-party folders", () => {
  assert.equal(checked("workers/greeter/README.md"), true);
  assert.equal(checked("packages/ui-sdk-effect/README.md"), true);
  assert.equal(checked("packages/ui-sdk-effect/tests/pin.test.ts"), true);
  assert.equal(
    checked("packages/ui-sdk-effect/upstream/packages/core/src/index.ts"),
    false
  );
  assert.equal(
    checked(
      "packages/console-blocks/src/generated/dashboardblocks/forms/forms-01.tsx"
    ),
    false
  );
  assert.equal(
    checked(
      "packages/console-blocks/registry-source/dashboardblocks/base/forms-01.json"
    ),
    false
  );
  assert.equal(
    checked("packages/console-blocks/registry-source/LICENSE.md"),
    true
  );
  assert.equal(checked("packages/console-blocks/src/build.ts"), true);
  assert.equal(checked("pnpm-lock.yaml"), false);
  assert.equal(checked(""), false);
});
