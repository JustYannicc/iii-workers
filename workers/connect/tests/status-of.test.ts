// The status an answer stands for (src/api.ts, statusOf): token_refused turns a 2xx or a 4xx whose
// body names the token refused into a 401, on the answers api.cloudflare.com gave to made-up
// tokens (fixtures/cloudflare-answers.json; the one for a valid token without permission is written
// by hand), matched on the message where one code means both; failed turns only a 2xx into a 400.
import assert from "node:assert/strict";

import { test } from "vitest";

import { statusOf } from "../src/api.ts";
import type { Service } from "../src/contracts.ts";
import CLOUDFLARE from "./fixtures/cloudflare-answers.json" with { type: "json" };

/** As connect's own identity check judges an answer. */
const checkStatusOf = (
  ...[service, body, status]: Parameters<typeof statusOf>
) => statusOf(service, body, status, "identity-check");

const service = (api: Partial<Service["api"]>): Service => ({
  api: { base_url: "https://api.example.com", ...api },
  auth: {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  },
  id: "dns",
  name: "DNS",
});

const cloudflare = service({
  token_refused: {
    field: "errors.0.message",
    values: ["Invalid access token"],
  },
});

/** An answer as Cloudflare gave it, judged as connect's identity check judges it. */
const judged = (answer: { readonly status: number; readonly body: string }) =>
  checkStatusOf(cloudflare, JSON.parse(answer.body), answer.status);

test("Cloudflare's answers to made-up tokens are refusals of the token; its 9109 for a token without permission, a missing header and the verify endpoint's 401 are not turned into one", () => {
  assert.equal(judged(CLOUDFLARE.zones_made_up_token), 401);
  // Its 400 for a malformed header is not listed: the same 400 can come from a header sent wrong.
  assert.equal(judged(CLOUDFLARE.zones_three_characters), 400);
  // The same code, 9109, with the message for a valid token that lacks permission: still a 403.
  assert.equal(judged(CLOUDFLARE.zones_valid_token_without_permission), 403);
  assert.equal(judged(CLOUDFLARE.zones_no_header), 403);
  // An endpoint the row never calls: a 401 already, whatever the entry lists.
  assert.equal(judged(CLOUDFLARE.verify_made_up_token), 401);
  // A message is compared exactly: another case, a word more or a word less is not it.
  for (const message of [
    "invalid access token",
    "Invalid access token now",
    "Invalid access",
  ]) {
    assert.equal(
      checkStatusOf(cloudflare, { errors: [{ code: 9109, message }] }, 403),
      403,
      message
    );
  }
  // A 5xx is never the token's fault.
  assert.equal(
    checkStatusOf(
      cloudflare,
      JSON.parse(CLOUDFLARE.zones_made_up_token.body),
      503
    ),
    503
  );
});

test("failed turns only a 2xx into a 400, and token_refused leaves an answer without it alone", () => {
  const slack = service({
    failed: { equals: false, field: "ok" },
    token_refused: { field: "error", values: ["invalid_auth"] },
  });
  assert.equal(statusOf(slack, { error: "invalid_auth", ok: false }, 200), 401);
  assert.equal(
    statusOf(slack, { error: "channel_not_found", ok: false }, 200),
    400
  );
  assert.equal(
    statusOf(slack, { error: "channel_not_found", ok: false }, 404),
    404
  );
  // A 4xx saying so is the token refused in the identity check only; a request's stays its 4xx.
  assert.equal(statusOf(slack, { error: "invalid_auth", ok: false }, 403), 403);
  assert.equal(
    checkStatusOf(slack, { error: "invalid_auth", ok: false }, 403),
    401
  );
  assert.equal(
    statusOf(service({}), JSON.parse(CLOUDFLARE.zones_made_up_token.body), 403),
    403
  );
});

test("a request's 4xx stays that 4xx whatever its body says; only the identity check reads the body as the token refused", () => {
  const body: unknown = JSON.parse(CLOUDFLARE.zones_made_up_token.body);
  assert.equal(statusOf(cloudflare, body, 403), 403);
  assert.equal(checkStatusOf(cloudflare, body, 403), 401);
  assert.equal(checkStatusOf(cloudflare, body, 503), 503);
});

test("a field is read from what the answer holds itself, never from what every object or array inherits", () => {
  const inherited = service({
    token_refused: { field: "errors.constructor.name", values: ["Array"] },
  });
  assert.equal(checkStatusOf(inherited, { errors: [] }, 403), 403);
  assert.equal(statusOf(inherited, { errors: [] }, 200), 200);
  const own = service({
    token_refused: { field: "errors.0.message", values: ["toString"] },
  });
  assert.equal(statusOf(own, { errors: [{}] }, 200), 200);
});

test("Withings' refusal, a status in a 200's JSON, is the token refused on its own answer; what a caller fetched that is not the API's JSON never is", () => {
  // As workers/withings describes it: a number compared as its digits.
  const withings = service({
    token_refused: {
      field: "status",
      values: ["100", "101", "102", "200", "401"],
    },
  });
  const refusal = { error: "invalid_token", status: 401 };
  assert.equal(statusOf(withings, refusal, 200), 401);
  assert.equal(statusOf(withings, { body: {}, status: 0 }, 200), 200);
  assert.equal(statusOf(withings, refusal, 200, "content"), 200);
  // Connect's own check reads it whatever the caller fetched.
  assert.equal(statusOf(withings, refusal, 200, "identity-check"), 401);
});
