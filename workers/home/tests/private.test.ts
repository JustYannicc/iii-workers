// What a home holds stays out of the engine's traces: the worker turns trace payloads off before
// anything is served, whatever the environment said.
import assert from "node:assert/strict";
import { test } from "node:test";

process.env.III_DISABLE_TRACE_PAYLOADS = "0";
await import("../src/private.ts");

await test("trace payloads are off once the worker's first import has run", () => {
  assert.equal(process.env.III_DISABLE_TRACE_PAYLOADS, "1");
});
