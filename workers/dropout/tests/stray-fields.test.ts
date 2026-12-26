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
        "dropout::membership::change": { action: "cancel" },
        "dropout::watching::list-items::add": { item_id: "i1", list: "l1" },
        "dropout::watching::list-items::remove": { item_id: "i1", list: "l1" },
        "dropout::watching::progress::set": {
          item_id: "i1",
          position_seconds: 0,
        },
        "dropout::watching::watched::set": { item_id: "i1", watched: true },
      },
      exported: Object.values(contracts),
      takesMore: {
        "dropout::watching::list-items::add": SHARED,
        "dropout::watching::list-items::remove": SHARED,
        "dropout::watching::progress::set": SHARED,
        "dropout::watching::watched::set": SHARED,
      },
    }),
    []
  );
});
