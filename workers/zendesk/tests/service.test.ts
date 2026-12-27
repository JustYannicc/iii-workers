// The description connect is given passes connect's own schema for a service, and asks for the
// header the ticket event goes by.
import assert from "node:assert/strict";

import { Service } from "connect/contracts";
import { Schema } from "effect";
import { test } from "vitest";

import { service } from "../src/service.ts";

test("Zendesk's clock comes back with its answers", () => {
  const decoded = Schema.decodeUnknownSync(Service)(service.service);
  assert.deepEqual(decoded.api.pass_headers, ["date"]);
});
