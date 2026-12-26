// The description connect is given: it must pass connect's own schema for a service.
import assert from "node:assert/strict";

import { Service } from "connect/contracts";
import { Schema } from "effect";
import { test } from "vitest";

import { service } from "../src/service.ts";

test("connect's schema takes Confluence's description, and hands on when Confluence answered", () => {
  const decoded = Schema.decodeUnknownSync(Service)(service.service);
  // Confluence's clock, not this machine's, says what is new to the events.
  assert.deepEqual(decoded.api.pass_headers, ["date"]);
});
