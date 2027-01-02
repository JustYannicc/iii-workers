// Every function of this worker either has a tool of Google's own that does what it does, or is said
// to have none, which decides where its requests may go on an account whose agents use the tools.
import assert from "node:assert/strict";

import { unsortedFunctions } from "google-suite/testing/tools";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { WITHOUT_TOOL } from "../src/without-tool.ts";

test("every function has a tool of Google's or is said to have none", () => {
  assert.deepEqual(
    unsortedFunctions(
      "google-contacts",
      Object.entries(contracts),
      WITHOUT_TOOL
    ),
    []
  );
});
