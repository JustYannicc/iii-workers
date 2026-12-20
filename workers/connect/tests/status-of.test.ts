// The status an answer stands for (src/api.ts, statusOf): token_refused turns a 2xx or a 4xx whose
// body names the token refused into a 401, on the answers api.cloudflare.com gave to made-up
// tokens (fixtures/cloudflare-answers.json; the one for a valid token without permission is written
// by hand), matched on the message where one code means both; failed turns only a 2xx into a 400.
import assert from "node:assert/strict";

import { test } from "vitest";

import { statusOf } from "../src/api.ts";
import type { Service } from "../src/contracts.ts";
import CLOUDFLARE from "./fixtures/cloudflare-answers.json" with { type: "json" };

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

/** An answer as Cloudflare gave it, judged as connect judges it. */
const judged = (answer: { readonly status: number; readonly body: string }) =>
  statusOf(cloudflare, JSON.parse(answer.body), answer.status);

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
      statusOf(cloudflare, { errors: [{ code: 9109, message }] }, 403),
      403,
      message
    );
  }
  // A 5xx is never the token's fault.
  assert.equal(
    statusOf(cloudflare, JSON.parse(CLOUDFLARE.zones_made_up_token.body), 503),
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
  assert.equal(statusOf(slack, { error: "invalid_auth", ok: false }, 403), 401);
  assert.equal(
    statusOf(service({}), JSON.parse(CLOUDFLARE.zones_made_up_token.body), 403),
    403
  );
});
