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
        "withings::changes::watch": {},
        "withings::data-export::create": {},
        "withings::goals::set": {},
        "withings::measures::add": { type: 1, value: 70 },
        "withings::measures::confirm": { group: 1, theirs: true },
        "withings::reminders::set": {},
        "withings::shares::create": {},
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
