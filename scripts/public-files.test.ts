import assert from "node:assert/strict";
import { test } from "node:test";

import { checked } from "./public-files.ts";

await test("check:public reads every file but the lockfile and ui-sdk's pinned files", () => {
  assert.equal(checked("workers/greeter/README.md"), true);
  assert.equal(checked("packages/ui-sdk-effect/README.md"), true);
  assert.equal(checked("packages/ui-sdk-effect/tests/pin.test.ts"), true);
  assert.equal(
    checked("packages/ui-sdk-effect/upstream/packages/core/src/index.ts"),
    false
  );
  assert.equal(checked("pnpm-lock.yaml"), false);
  assert.equal(checked(""), false);
});
