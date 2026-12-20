// With payloads on too, `layer()` leaves `fetch` as it was: the SDK's helpers' patch would add the
// caller's `traceparent` and `baggage` to every request, whatever host it goes to. The control,
// the helpers patching `fetch` under the SDK's default telemetry, is in trace-headers.test.ts.
import assert from "node:assert/strict";

import { test } from "vitest";

import { greetThroughLayer } from "./engine-stand-in.ts";

delete process.env.III_DISABLE_TRACE_PAYLOADS;
const original = globalThis.fetch;

test("with payloads on, the running layer leaves fetch unpatched too", async () => {
  const { answer } = await greetThroughLayer(() =>
    globalThis.fetch === original ? "unpatched" : "patched"
  );
  assert.deepEqual(answer, { greeting: "unpatched" });
});
