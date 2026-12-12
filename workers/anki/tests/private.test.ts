import assert from "node:assert/strict";
import { test } from "node:test";

await test("the worker keeps function payloads out of the engine's traces", async () => {
  delete process.env.III_DISABLE_TRACE_PAYLOADS;
  await import("iii-effect/private");
  assert.equal(process.env.III_DISABLE_TRACE_PAYLOADS, "1");
});
