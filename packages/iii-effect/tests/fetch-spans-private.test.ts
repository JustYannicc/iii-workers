// A worker with payloads off: `layer()` leaves `fetch` as it was, so no request's address or
// query reaches a span through the SDK's helpers. fetch-spans-public.test.ts is the same worker
// with payloads on, where the helpers patch it.
import "../src/private.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { greetThroughLayer } from "./engine-stand-in.ts";

const original = globalThis.fetch;

await test("with payloads off, the running layer leaves fetch unpatched", async () => {
  const { answer } = await greetThroughLayer(() =>
    globalThis.fetch === original ? "unpatched" : "patched"
  );
  assert.deepEqual(answer, { greeting: "unpatched" });
});
