// What the functions that open something say of it, so iii's harness links it to the chat that asked.
import assert from "node:assert/strict";

import { Predicate } from "effect";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

// Prevents: a function that changes or only reads something linking it to the chat as new.
test("only what opens one item says so", () => {
  const opening = Object.values(contracts).flatMap((each) =>
    Predicate.hasProperty(each, "createsLinkedItem") &&
    Predicate.hasProperty(each, "id")
      ? [each.id]
      : []
  );
  assert.deepEqual(opening.toSorted(), [
    "gitlab::issue::create",
    "gitlab::issue::create-any",
    "gitlab::mr::create",
    "gitlab::mr::create-any",
  ]);
});
