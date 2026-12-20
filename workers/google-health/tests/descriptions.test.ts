// Every service description google-health registers is one connect takes: a refused one is never
// registered, and its functions fail as if the service did not exist. connect's stand-in holds a
// description to the same rules as `connect::services::register`, a name included.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Layer, Predicate } from "effect";
import { test } from "vitest";

import * as services from "../src/service.ts";

const described = Object.entries(services).flatMap(([exported, value]) =>
  Predicate.hasProperty(value, "service") &&
  Predicate.hasProperty(value.service, "id")
    ? [{ exported, kit: value }]
    : []
);

test("google-health registers every service it describes", () => {
  assert.deepEqual(described.map(({ exported }) => exported).toSorted(), [
    "cycle",
    "heartRhythm",
    "location",
    "mind",
    "nutrition",
    "profile",
    "service",
  ]);
});

for (const { exported, kit } of described) {
  test(`connect takes the ${exported} description`, () => {
    assert.doesNotThrow(() =>
      withConnect(
        Layer.empty,
        { body: {}, status: 200 },
        { service: kit.service }
      )
    );
  });
}
