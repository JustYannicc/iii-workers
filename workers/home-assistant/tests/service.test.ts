// What home-assistant tells Connect about itself: Connect's own rules take the description as it
// is, so the worker registers when it starts (a description Connect refuses leaves the worker at
// needs_connect_account), and the key is read by this worker alone.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Layer } from "effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { homeAssistant } from "../src/service.ts";

test("Connect takes home-assistant's description as it is", () => {
  // withConnect runs Connect's own check of a description and throws on what Connect refuses.
  assert.doesNotThrow(() =>
    withConnect(
      Layer.empty,
      { body: {}, status: 200 },
      {
        service: homeAssistant.service,
      }
    )
  );
});

test("its key is read by its own worker, under the worker's own name and no other suite", () => {
  const { service } = homeAssistant;
  assert.equal(service.id, manifest.name);
  assert.equal(service.suite, undefined);
  assert.ok(
    service.auth.type === "api_key" && service.auth.read_by === "owner"
  );
});
