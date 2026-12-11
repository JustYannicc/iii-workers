import assert from "node:assert/strict";
import { test } from "node:test";

import type { WideEvent } from "evlog";

import { engineDrain, toEngineLog } from "../src/event-record.ts";
import { MAX_EVENT_BYTES, prepareEvent } from "../src/event-safe.ts";
import { at } from "./events.ts";

const event: WideEvent = {
  action: "greeter::greet",
  durationMs: 3,
  environment: "test",
  greeting: { name: "Ada" },
  iii: { caller: { worker: "caller" }, function: "greeter::greet" },
  level: "info",
  outcome: "success",
  service: "greeter",
  spanId: "00f067aa0ba902b7",
  tags: ["a", "b"],
  timestamp: "2026-12-04T12:00:00.000Z",
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
};

/** What the drain gets: the event after evlog's enrich hook. */
const record = (raw: WideEvent) => {
  const prepared: WideEvent = { ...raw };
  prepareEvent({ event: prepared });
  return toEngineLog(prepared);
};
const bodyOf = (raw: WideEvent): unknown =>
  JSON.parse(record(raw).payload.message);

await test("a wide event becomes an engine::log call in its own trace, its key fields as data", () => {
  const log = record(event);
  assert.equal(log.functionId, "engine::log::info");
  assert.equal(log.payload.message, JSON.stringify(event));
  assert.equal(log.payload.trace_id, event.traceId);
  assert.equal(log.payload.span_id, event.spanId);
  assert.equal(log.payload.service_name, "greeter");
  assert.deepEqual(log.payload.data, {
    action: "greeter::greet",
    "evlog.wide_event": true,
    "iii.caller.worker": "caller",
    "iii.function": "greeter::greet",
    level: "info",
    outcome: "success",
    timestamp: "2026-12-04T12:00:00.000Z",
  });
});

await test("an event without a valid trace id is still recorded, naming no trace", () => {
  const log = record({ ...event, traceId: "nope" });
  assert.equal(log.payload.trace_id, undefined);
  assert.equal(log.payload.span_id, undefined);
});

await test("a fatal event goes to engine::log::error and keeps fatal in its data", () => {
  const log = record({ ...event, level: "fatal" });
  assert.equal(log.functionId, "engine::log::error");
  assert.equal(log.payload.data.level, "fatal");
});

await test("the drain sends each event as one engine::log call without waiting for an answer", async () => {
  const calls: unknown[] = [];
  const drain = engineDrain(async (functionId, payload) => {
    calls.push({ functionId, payload });
    await Promise.resolve();
  });
  const prepared: WideEvent = { ...event };
  prepareEvent({ event: prepared });
  await drain({ event: prepared });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], toEngineLog(prepared));
});

await test("an event JSON cannot hold becomes an engine::log call anyway", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.deepEqual(
    at(
      bodyOf({
        ...event,
        odd: { big: 2n ** 70n, cycle, fn: () => 1, nan: Number.NaN },
      }),
      "odd"
    ),
    {
      big: "1180591620717411303424",
      cycle: { self: "[Truncated]" },
      nan: "NaN",
    }
  );
});

await test("the same object in two places is copied twice, not cut as a cycle", () => {
  const shared = { id: 7 };
  assert.deepEqual(
    at(bodyOf({ ...event, a: shared, b: { again: shared } }), "b.again"),
    {
      id: 7,
    }
  );
});

await test("a getter that throws is read as [Unreadable]", () => {
  const odd = {
    fine: 1,
    get broken() {
      throw new Error("no");
    },
  };
  assert.deepEqual(at(bodyOf({ ...event, odd }), "odd"), {
    broken: "[Unreadable]",
    fine: 1,
  });
});

await test("an oversized event keeps its core fields and names what it dropped", () => {
  const log = record({ ...event, blob: "x".repeat(MAX_EVENT_BYTES) });
  assert.ok(log.payload.message.length < MAX_EVENT_BYTES);
  const body: unknown = JSON.parse(log.payload.message);
  assert.equal(at(body, "traceId"), event.traceId);
  assert.deepEqual(at(body, "truncated.dropped"), ["greeting", "tags", "blob"]);
});

await test("a huge core field is capped too", () => {
  const huge = "y".repeat(2 * 1024 * 1024);
  const log = record({ ...event, error: { message: huge, name: "Error" } });
  assert.ok(Buffer.byteLength(log.payload.message) <= MAX_EVENT_BYTES);
  const message = String(at(JSON.parse(log.payload.message), "error.message"));
  assert.ok(message.length < 3000);
  assert.match(message, /more characters\]$/u);
  // A huge list in a core field: the event keeps what finds and counts it.
  const many = record({
    ...event,
    iii: { refused: Array.from({ length: 50_000 }, (_, i) => `f${i}`) },
  });
  assert.ok(Buffer.byteLength(many.payload.message) <= MAX_EVENT_BYTES);
  assert.equal(at(JSON.parse(many.payload.message), "traceId"), event.traceId);
});

await test("an event's error loses this host's paths, message, stack and cause, and nothing else does", () => {
  const cwd = process.cwd();
  const body = bodyOf({
    ...event,
    error: {
      cause: { message: `open ${cwd}/data/x.json failed` },
      message: `fetch https://api.example.com/v1/users at ${cwd}/src/a.ts`,
      stack: `Error: x\n    at f (${cwd}/src/a.ts:1:2)`,
    },
    note: "3/4 and/or 12/04/2026",
  });
  assert.equal(
    at(body, "error.message"),
    "fetch https://api.example.com/v1/users at src/a.ts"
  );
  assert.equal(at(body, "error.stack"), "Error: x\n    at f (src/a.ts:1:2)");
  assert.equal(at(body, "error.cause.message"), "open data/x.json failed");
  assert.equal(at(body, "note"), "3/4 and/or 12/04/2026");
});
