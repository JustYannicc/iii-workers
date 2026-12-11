// What the worker reads from a person's account stays out of the engine's traces, whatever the
// environment says.
import assert from "node:assert/strict";
import { test } from "node:test";

import { keepPayloadsOutOfTraces } from "../src/private.ts";

await test("trace payloads are turned off even when the environment turns them on", () => {
  process.env.III_DISABLE_TRACE_PAYLOADS = "0";
  keepPayloadsOutOfTraces();
  assert.equal(process.env.III_DISABLE_TRACE_PAYLOADS, "1");
});
