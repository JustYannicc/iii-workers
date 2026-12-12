// `layer()` in a worker whose environment turns the SDK's OpenTelemetry off: there is no
// OpenTelemetry logger, and the wide event still reaches the engine through its log functions.
import assert from "node:assert/strict";
import { test } from "node:test";

import { isRecord } from "../src/is-record.ts";
import { greetThroughLayer } from "./engine-stand-in.ts";

process.env.OTEL_ENABLED = "false";

await test("with the SDK's OpenTelemetry off, the wide event still reaches the engine", async () => {
  const original = console.debug;
  console.debug = () => {
    // The SDK says on debug that OpenTelemetry is off.
  };
  try {
    const { answer, log } = await greetThroughLayer();
    assert.deepEqual(answer, { greeting: "Hi Ada" });
    assert.equal(log?.functionId, "engine::log::info");
    assert.equal(log.payload.service_name, "stand-in");
    assert.ok(isRecord(log.payload.data));
    assert.equal(log.payload.data["evlog.wide_event"], true);
    assert.equal(log.payload.trace_id, undefined);
    assert.equal(log.payload.span_id, undefined);
  } finally {
    console.debug = original;
  }
});
