// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("every write refuses a field it does not take, by its name", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "reader::read": { link: "https://example.com" },
        "reader::web::fetch": {
          max_bytes: 1000,
          timeout_ms: 1000,
          url: "https://example.com",
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "reader::web::fetch":
          "iii's web worker calls it, and a new one may send more.",
      },
    }),
    []
  );
});
