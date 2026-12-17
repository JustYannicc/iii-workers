import assert from "node:assert/strict";

import { test } from "vitest";

import { checkCanaries, evidence, marker } from "./privacy.ts";

test("a nested span leak names the source without printing the payload", () => {
  const prompt = marker();
  const spans = evidence(
    "spans",
    JSON.stringify({
      spans: [
        { events: [{ attributes: [["body", JSON.stringify({ prompt })]] }] },
      ],
      storage: { completeness: "complete", known_dropped_spans: 0 },
      total: 1,
    })
  );
  assert.throws(
    () => {
      checkCanaries("spans", spans.join(""), { prompt });
    },
    { message: "spans retained the prompt canary" }
  );
});

test("missing or partial telemetry cannot give a clean result", () => {
  for (const page of [
    null,
    { logs: [], total: 0 },
    { logs: [{}], total: 2 },
    { logs: Array.from({ length: 1000 }, () => ({})), total: 1000 },
  ]) {
    assert.throws(() => evidence("logs", JSON.stringify(page)));
  }
  for (const storage of [
    undefined,
    { completeness: "partial", known_dropped_spans: 0 },
    { completeness: "complete", known_dropped_spans: 1 },
  ]) {
    assert.throws(() =>
      evidence("spans", JSON.stringify({ spans: [{}], storage, total: 1 }))
    );
  }
  assert.deepEqual(
    evidence("logs", JSON.stringify({ logs: [{ status: 200 }], total: 1 })),
    ['{"status":200}']
  );
});
