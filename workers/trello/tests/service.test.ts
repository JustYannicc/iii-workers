// The description connect is given: it must pass connect's own schema for a service, or the
// worker would start and nobody could ever sign in.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";
import { Service } from "signalbox-connect/contracts";

import { service } from "../src/service.ts";

await test("connect's schema takes Trello's description, as an operator-client OAuth sign-in of its own", () => {
  const decoded = Schema.decodeUnknownSync(Service)(service.service);
  assert.equal(decoded.auth.type, "oauth2");
  assert.ok(decoded.auth.type === "oauth2");
  assert.equal(decoded.auth.client.type, "operator");
  assert.equal(decoded.auth.rotating_refresh_tokens, true);
  // Without offline_access Atlassian hands out no refresh token, and every sign-in ends in an hour.
  assert.ok(decoded.auth.scopes.includes("offline_access"));
  assert.equal(decoded.suite, undefined);
});
