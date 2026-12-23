// What each refusal of a renewal says, by the name and the status the services write it with: OAuth's
// (RFC 6749 5.2), GitHub's and Slack's, and AWS's
// (https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference/CommonErrors.html).
import assert from "node:assert/strict";

import { test } from "vitest";

import { judgeRenewal } from "../src/renewal-answer.ts";

test.each([
  // The sign-in is over.
  ["invalid_grant", 400, "ended"],
  ["invalid_grant", 403, "ended"],
  ["InvalidGrantException", 400, "ended"],
  ["com.amazonaws.ssooidc#ExpiredTokenException", 400, "ended"],
  ["bad_refresh_token", 400, "ended"],
  ["Unauthorized", 401, "ended"],
  [undefined, 401, "ended"],
  // Nothing is said about it.
  ["ThrottlingException", 400, "passing"],
  ["RequestTimeoutException", 408, "passing"],
  ["RequestAbortedException", 400, "passing"],
  ["InternalFailure", 500, "passing"],
  ["slow_down", 400, "passing"],
  ["temporarily_unavailable", 400, "passing"],
  ["ratelimited", 400, "passing"],
  [undefined, 408, "passing"],
  [undefined, 429, "passing"],
  [undefined, 502, "passing"],
  // A no that may pass.
  [undefined, 403, "bare_403"],
  ["Forbidden", 403, "bare_403"],
  ["Bad Request", 400, "refused"],
  ["invalid_request", 400, "refused"],
  [undefined, 404, "refused"],
] as const)("%s with a %s is %s", (named, status, says) => {
  assert.equal(judgeRenewal({ error: named, limited: false, status }), says);
});

test.each([
  [undefined, 403, "passing"],
  ["Bad Request", 400, "passing"],
  ["invalid_grant", 400, "ended"],
] as const)(
  "%s with a %s that says when to come back is %s: only what ends the sign-in counts then",
  (named, status, says) => {
    assert.equal(judgeRenewal({ error: named, limited: true, status }), says);
  }
);
