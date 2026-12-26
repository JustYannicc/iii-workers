// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Google Cloud.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "google-cloud::apis::ensure": {},
        "google-cloud::apis::look-again": {},
        "google-cloud::projects::create": {
          project_id: "example-1",
        },
        "google-cloud::services::enable": {
          project_id: "example-1",
          services: ["drive.googleapis.com"],
        },
      },
      exported: Object.values(contracts),
      takesMore: {
        "google-cloud::apis::look-again":
          "The engine puts fields of its own into what it hands an observer.",
      },
    }),
    []
  );
});
