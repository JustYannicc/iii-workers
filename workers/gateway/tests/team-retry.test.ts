import assert from "node:assert/strict";

import { test } from "vitest";

import { retryDelay } from "../src/team/retry.ts";

test("long provider cooldowns do not fall back to a minute", () => {
  const now = Date.UTC(2026, 0, 1);
  assert.equal(retryDelay("31536000", now), 31_536_000);
  assert.equal(retryDelay(new Date(now + 300_000).toUTCString(), now), 300);
  assert.equal(retryDelay("0", now), 0);
  assert.equal(retryDelay("invalid", now), 60);
  // A date already past asks for no wait; a date in another format is invalid.
  assert.equal(retryDelay(new Date(now - 300_000).toUTCString(), now), 0);
  assert.equal(retryDelay("2026-01-01T00:05:00Z", now), 60);
  assert.ok(
    Number.isSafeInteger(retryDelay("9".repeat(500), now) * 1000 + now)
  );
});
