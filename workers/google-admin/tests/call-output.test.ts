import assert from "node:assert/strict";

import { test } from "vitest";

import { checkCallOutput } from "../live/call-output.ts";

const SENTINEL = "sentinel-7f3a-secret-value";

test("a protected live call matches only its redacted key summary", () => {
  const result = checkCallOutput(true, "result keys: {codes[]}", {
    codes: [SENTINEL],
  });

  assert.equal(result.matches, true);
  assert.equal(JSON.stringify(result).includes(SENTINEL), false);
});

test("a protected live call mismatch never prints its response values", () => {
  const result = checkCallOutput(true, JSON.stringify({ codes: [SENTINEL] }), {
    codes: [SENTINEL],
  });

  assert.equal(result.matches, false);
  assert.equal(JSON.stringify(result).includes(SENTINEL), false);
});

test("an ordinary live call still compares its JSON result", () => {
  assert.deepEqual(
    checkCallOutput(false, '{"greeting":"Hello Ada"}', {
      greeting: "Hello Ada",
    }),
    { matches: true }
  );
});
