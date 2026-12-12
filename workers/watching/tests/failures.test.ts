// Connect's failures in the layer's words: what a person must do, and what is worth trying later.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";

import { asServiceFailed } from "../src/failures.ts";
import { NotOffered } from "../src/shapes.ts";

const map = asServiceFailed("example");

await test("a sign-in that ended carries its link once", () => {
  const url = "http://127.0.0.1:3111/connect#example";
  const failed = map({
    _tag: "SignInRequired",
    message: `example needs a sign-in: ${url}`,
    sign_in_url: url,
  });
  assert.equal(failed.code, "sign_in_required");
  assert.equal(failed.message.split(url).length - 1, 1);
});

const refused = (status: number) =>
  map({ _tag: "ServiceRefused", message: "no", status }).code;

await test("a busy or broken service is unavailable, a refused request refused, a missing one not found", () => {
  assert.equal(refused(429), "unavailable");
  assert.equal(refused(503), "unavailable");
  assert.equal(refused(403), "refused");
  assert.equal(refused(404), "not_found");
});

const refusal = (
  reason: string,
  route: string,
  capability = "resume positions"
) => new NotOffered({ capability, reason, route, service: "example" }).message;

const failure = (route: string) => ({
  _tag: "NotOffered",
  capability: "resume positions",
  reason: "the API has no such field.",
  route,
  service: "example",
});

await test("a refusal reads as sentences whatever its parts end in, and needs a route", () => {
  const plain =
    "The example backend does not offer resume positions: the API has no such field. It needs the web app.";
  assert.equal(refusal("the API has no such field", "the web app"), plain);
  assert.equal(refusal("the API has no such field.", "the web app."), plain);
  assert.equal(refusal(" the API has no such field. ", "the web app. "), plain);
  assert.equal(
    refusal("the API has no such field", "the web app", " resume positions "),
    plain
  );
  assert.equal(
    refusal("is it there?", "the web app"),
    "The example backend does not offer resume positions: is it there? It needs the web app."
  );
  const decode = Schema.decodeUnknownExit(NotOffered);
  assert.equal(decode(failure(""))._tag, "Failure");
  assert.equal(decode(failure("  "))._tag, "Failure");
  assert.equal(decode(failure("the web app"))._tag, "Success");
});
