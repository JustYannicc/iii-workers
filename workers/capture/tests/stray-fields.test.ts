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
        "capture::keep": { createdAt: 1, id: "c1", text: "Hello" },
        "capture::put": {
          item: {
            audio: "",
            createdAt: 1,
            id: "c1",
            source: "mac",
            text: "Hello",
          },
        },
        "capture::transcribe": { action: "queue", id: "c1" },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
