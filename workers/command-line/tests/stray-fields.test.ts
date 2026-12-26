// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no tool.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "command-line::check": {},
        "command-line::run": {
          account: "work",
          args: ["x1"],
          tool: "glab",
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "command-line::check":
          "The engine puts fields of its own into what it hands an observer. It observes connect's account changes.",
      },
    }),
    []
  );
});
