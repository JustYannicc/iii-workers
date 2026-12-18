import assert from "node:assert/strict";

import { test } from "vitest";

import { isRateLimitError } from "./lander-io.ts";

test("rate-limit responses are distinguished from ordinary API refusals", () => {
  assert.equal(
    isRateLimitError("gh: API rate limit exceeded (HTTP 403)"),
    true
  );
  assert.equal(
    isRateLimitError("gh: secondary rate limit exceeded (HTTP 429)"),
    true
  );
  assert.equal(isRateLimitError("x-ratelimit-remaining: 0"), true);
  assert.equal(isRateLimitError("gh: Not Found (HTTP 404)"), false);
  assert.equal(isRateLimitError("gh: rate limit (HTTP 422)"), false);
});
