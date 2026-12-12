// The control for fetch-spans-private.test.ts: with payloads on, the SDK's helpers patch `fetch`
// while the layer runs, so the private test would fail if `layer()` stopped turning it off.
import assert from "node:assert/strict";
import { test } from "node:test";

import { greetThroughLayer } from "./engine-stand-in.ts";

delete process.env.III_DISABLE_TRACE_PAYLOADS;
const original = globalThis.fetch;

await test("with payloads on, the running layer's fetch is the helpers' patch", async () => {
  const { answer } = await greetThroughLayer(() =>
    globalThis.fetch === original ? "unpatched" : "patched"
  );
  assert.deepEqual(answer, { greeting: "patched" });
});
