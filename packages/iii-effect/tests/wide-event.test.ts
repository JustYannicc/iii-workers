import assert from "node:assert/strict";
import { test } from "node:test";

import { trace } from "@opentelemetry/api";
import type { WideEvent } from "evlog";

import { toLogRecord } from "../src/wide-event.ts";

const event: WideEvent = {
  action: "hello::greet",
  durationMs: 3,
  environment: "test",
  iii: { caller: { worker: "caller" }, function: "hello::greet" },
  level: "info",
  outcome: "success",
  service: "signalbox-hello",
  spanId: "00f067aa0ba902b7",
  tags: ["a", "b"],
  timestamp: "2026-12-04T12:00:00.000Z",
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
};

await test("a wide event becomes a log record in its own trace", () => {
  const record = toLogRecord(event);
  assert.equal(record.body, JSON.stringify(event));
  assert.equal(record.severityText, "INFO");
  assert.ok(record.context !== undefined);
  assert.deepEqual(
    trace.getSpanContext(record.context)?.traceId,
    event.traceId
  );
  assert.equal(record.attributes["iii.function"], "hello::greet");
  assert.equal(record.attributes["iii.caller.worker"], "caller");
  assert.equal(record.attributes.tags, '["a","b"]');
  assert.equal(record.attributes["evlog.wide_event"], true);
});

await test("an event without a valid trace id is still recorded, outside any trace", () => {
  const record = toLogRecord({ ...event, traceId: "nope" });
  assert.equal(record.context, undefined);
});
