// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Home Assistant.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "home-assistant::home::act": {
          action: "light.turn_on",
        },
        "home-assistant::home::image": {
          entity: "light.desk",
          upload: {
            gif: "x1",
            jpeg: "x1",
            png: "x1",
            webp: "x1",
          },
        },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
