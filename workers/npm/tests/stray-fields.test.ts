// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no npm.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "npm::packages::deprecate": {
          message: "Use 2.0.0 instead.",
          package: "example",
          version: "1.4.0",
        },
        "npm::packages::publish": {
          file: {
            bucket: "b",
            key: "a.tgz",
          },
          integrity: `sha512-${"a".repeat(86)}==`,
          package: "example",
          tag: "next",
          version: "1.4.0",
        },
        "npm::packages::stage": {
          file: {
            bucket: "b",
            key: "a.tgz",
          },
          integrity: `sha512-${"a".repeat(86)}==`,
          package: "example",
          tag: "next",
          version: "1.4.0",
        },
        "npm::tags::remove": {
          package: "example",
          tag: "next",
        },
        "npm::tags::set": {
          package: "example",
          tag: "next",
          version: "1.4.0",
        },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
