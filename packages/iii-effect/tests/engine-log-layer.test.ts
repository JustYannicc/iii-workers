// `layer()` with the real SDK against the engine stand-in: an invocation's wide event reaches the
// engine as an `engine::log::*` call, in the invocation's trace.
import assert from "node:assert/strict";
import { test } from "node:test";

import { isRecord } from "../src/is-record.ts";
import { greetThroughLayer } from "./engine-stand-in.ts";

await test("an invocation's wide event reaches the engine as engine::log::info in its trace", async () => {
  const { answer, log } = await greetThroughLayer();
  assert.deepEqual(answer, { greeting: "Hi Ada" });
  assert.equal(log?.functionId, "engine::log::info");
  assert.equal(log.payload.service_name, "stand-in");
  assert.match(String(log.payload.trace_id), /^[0-9a-f]{32}$/u);
  assert.match(String(log.payload.span_id), /^[0-9a-f]{16}$/u);
  assert.ok(isRecord(log.payload.data));
  assert.equal(log.payload.data["evlog.wide_event"], true);
  assert.equal(log.payload.data.level, "info");
});
