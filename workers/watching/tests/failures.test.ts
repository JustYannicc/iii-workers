// Connect's failures in the layer's words: what a person must do, and what is worth trying later.
import assert from "node:assert/strict";
import { test } from "node:test";

import { asServiceFailed } from "../src/failures.ts";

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
