// What connect says about a service's answer is its own: a status in its words, a code only while
// it is a short word, and a Content-Type cut down to its media type and charset.
import assert from "node:assert/strict";

import { test } from "vitest";

import { contentTypeOf } from "../src/api.ts";
import { codeOf, codeSaid, statusSaid } from "../src/said.ts";

test("a status is said in connect's words", () => {
  assert.equal(statusSaid(404), "HTTP 404, has nothing there");
  assert.equal(statusSaid(503), "HTTP 503, had trouble answering");
  assert.equal(statusSaid(418), "HTTP 418, refused the request");
});

test("a code is kept only while it is a short word, which cannot carry a key", () => {
  assert.equal(codeOf("invalid_grant"), "invalid_grant");
  assert.equal(codeOf("InvalidValue"), "invalidvalue");
  assert.equal(codeOf("sk_live_0123456789"), "unknown");
  assert.equal(codeOf("a".repeat(40)), "unknown");
  assert.equal(codeOf(undefined), "unknown");
  assert.equal(codeSaid("invalid_client"), "the app's client was refused");
  assert.equal(codeSaid("weird_thing"), "the service refused (weird_thing)");
});

test("a Content-Type is passed on as its media type and charset alone", () => {
  assert.equal(
    contentTypeOf("application/json; charset=UTF-8"),
    "application/json; charset=utf-8"
  );
  assert.equal(
    contentTypeOf('text/plain; token="sk_live_abc"; charset=utf-8'),
    "text/plain; charset=utf-8"
  );
  assert.equal(
    contentTypeOf("application/vnd.api+json"),
    "application/vnd.api+json"
  );
  assert.equal(contentTypeOf("not a type"), null);
  assert.equal(contentTypeOf(undefined), null);
});
