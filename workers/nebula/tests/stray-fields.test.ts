// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const SHARED =
  "Its contract is watching's, which every worker behind it shares.";

test("every write refuses a field it does not take, by its name", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "nebula::following::set": { channel: "c1", following: true },
        "nebula::membership::change": { action: "cancel" },
        "nebula::watching::list-items::add": { item_id: "i1", list: "l1" },
        "nebula::watching::list-items::remove": { item_id: "i1", list: "l1" },
        "nebula::watching::progress::set": {
          item_id: "i1",
          position_seconds: 0,
        },
        "nebula::watching::watched::set": { item_id: "i1", watched: true },
      },
      exported: Object.values(contracts),
      takesMore: {
        "nebula::watching::list-items::add": SHARED,
        "nebula::watching::list-items::remove": SHARED,
        "nebula::watching::progress::set": SHARED,
        "nebula::watching::watched::set": SHARED,
      },
    }),
    []
  );
});
