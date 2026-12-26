// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("every write refuses a field it does not take, by its name, or says why it takes more", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "inbox::answer": { id: "i1", replies: [{ choices: ["Yes"] }] },
        "inbox::decide-link": { function_call_id: "c1", session_id: "s1" },
        "inbox::raise": { requestId: "r1", title: "Go ahead?" },
        "inbox::refresh": {},
        "inbox::take": { id: "i1" },
      },
      exported: Object.values(contracts),
      takesMore: {
        "inbox::decide-link":
          "page-calls is released apart from this worker, and the person's click has to open the page.",
        "inbox::refresh":
          "The engine adds its own fields to what an observer gets.",
      },
    }),
    []
  );
});
