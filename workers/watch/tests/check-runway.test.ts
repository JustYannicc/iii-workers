import assert from "node:assert/strict";

import type { JsonObject } from "effect/Schema";
import { test } from "vitest";

import { checkRunway } from "../src/check-runway.ts";
import { meteredExample } from "./metered-example.ts";

const sample = meteredExample();
const encode = (value: JsonObject) => Buffer.from(JSON.stringify(value));
const text = JSON.stringify(sample);
const answer = {
  firstMissAfterMinutes: 4,
  oneLimitResetAfterMinutes: 8,
  fullMinuteAfterPauseMinutes: 18,
  bindingLimits: 3,
  requiredRefills: 3,
};

test("only relative times and counts leave the checked calculation", () => {
  assert.deepEqual(checkRunway(encode(sample)), answer);
  const renamed = text
    .replaceAll("example", "opaque-provider")
    .replaceAll("slot-a", "opaque-account")
    .replaceAll("model-a", "opaque-model")
    .replaceAll("short", "opaque-bucket");
  assert.deepEqual(checkRunway(Buffer.from(renamed)), answer);
  assert.deepEqual(
    checkRunway(Buffer.from(JSON.stringify(sample, null, 2))),
    answer
  );
});

test("a single tied limit can reset earlier than the full minute", () => {
  const reversed = meteredExample();
  for (const row of reversed.readings.history) {
    for (const route of row.routes) {
      route.windows.reverse();
    }
  }
  assert.deepEqual(checkRunway(encode(reversed)), {
    ...answer,
    oneLimitResetAfterMinutes: 18,
  });
});

test("consistently omitted readings cannot narrow the declared limits", () => {
  const missing = meteredExample();
  for (const row of missing.readings.history) {
    for (const route of row.routes) {
      route.windows.splice(1, 1);
    }
  }
  assert.equal(checkRunway(encode(missing)), null);
  const { expected, readings, schema } = sample;
  for (const value of [
    { expected, readings },
    { schema, readings },
    { ...sample, schema: 1 },
    { ...sample, expected: null },
    { ...sample, expected: { ...expected, complete: false } },
    { ...sample, expected: { ...expected, aliases: ["other"] } },
    {
      ...sample,
      expected: { ...expected, windows: expected.windows.slice(1) },
    },
    { ...sample, expected: { ...expected, extra: true } },
    { ...sample, readings: { ...readings, extra: true } },
    { ...sample, extra: true },
  ]) {
    assert.equal(checkRunway(encode(value)), null);
  }
});

test("refuse stale, incomplete, oversized, malformed or ambiguous input", () => {
  const { readings } = sample;
  for (const input of [
    encode({
      ...sample,
      readings: { ...readings, now: readings.now + 120_000 },
    }),
    encode({
      ...sample,
      readings: { ...readings, history: readings.history.slice(1) },
    }),
    Buffer.from(text.replace('"connected":true', '"connected":false')),
    Buffer.from(text.replace('"streams":0', '"streams":1')),
    Buffer.from(text.replace('"streams":0', '"streams":0.5')),
    Buffer.from(
      text.replace('"healthy":true', '"healthy":false,"healthy":true')
    ),
    Buffer.from(text.replace('"limit":720', '"limit":720.00000000000001')),
    Buffer.from(text.replace('"remaining":', '"unexpected":true,"remaining":')),
    Buffer.from('{"invalid":'),
    Buffer.concat([Buffer.from(text), Buffer.of(255)]),
    Buffer.from(text.padEnd(2 * 1024 * 1024 + 1)),
  ]) {
    assert.equal(checkRunway(input), null);
  }
});

test("do not report a time when a full rate bucket cannot cover a minute", () => {
  const { expected, readings } = meteredExample();
  const tiny = {
    bucket: "tiny",
    shared: true,
    kind: "rate",
    unit: "requests",
    limit: 4,
  } as const;
  const periodMs = 240 * 60_000;
  const resetAt = readings.now + 7 * 60_000;
  const extra = {
    ...tiny,
    schedule: { cadence: "fixed", periodMs, anchor: resetAt },
  };
  for (const row of readings.history) {
    for (const route of row.routes) {
      route.windows.push({
        ...tiny,
        cadence: "fixed",
        periodMs,
        resetAt,
        remaining: 3,
        reserved: 0,
        observedAt: row.at,
      });
    }
  }
  assert.equal(
    checkRunway(
      encode({
        ...sample,
        readings,
        expected: {
          ...expected,
          windows: [...expected.windows, extra],
        },
      })
    ),
    null
  );
});
