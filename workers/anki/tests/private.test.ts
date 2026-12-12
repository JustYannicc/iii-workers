import assert from "node:assert/strict";
import { test } from "node:test";

await test("the worker keeps function payloads out of the engine's traces, whatever the environment says", async () => {
  process.env.III_DISABLE_TRACE_PAYLOADS = "0";
  await import("../src/private.ts");
  assert.equal(process.env.III_DISABLE_TRACE_PAYLOADS, "1");
});
