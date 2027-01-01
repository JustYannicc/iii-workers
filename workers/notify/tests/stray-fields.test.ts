// What a write takes beside its own fields, and why. No engine.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const ARRIVES =
  "Workers are released apart from this one, and a notice has to arrive.";

test("a write takes a call with a field it does not know, so that no notice is lost", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "notify::chat-notice": {
          id: "n1",
          kind: "done",
          op: "send",
          revision: 1,
          session_id: "s1",
        },
        "notify::send": {
          body: "A payment waits for you.",
          title: "Approval waiting",
        },
        "notify::tell-way": {
          id: "n1",
          kind: "told",
          op: "send",
          revision: 1,
          title: "Ready",
          urgent: false,
        },
        "notify::withdraw": { deliveryId: "d1" },
      },
      exported: Object.values(contracts),
      takesMore: {
        "notify::chat-notice": ARRIVES,
        "notify::send": ARRIVES,
        "notify::tell-way": ARRIVES,
        "notify::withdraw": ARRIVES,
      },
    }),
    []
  );
});
