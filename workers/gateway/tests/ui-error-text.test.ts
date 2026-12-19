import assert from "node:assert/strict";

import { test } from "vitest";

import { errorText } from "../ui/src/error-text.ts";

test("a failed read shows the SDK envelope's message, short, never the raw JSON", () => {
  assert.equal(errorText(null), null);
  assert.equal(
    errorText(
      '{"code":"invocation_failed","message":"main could not be reached: connection refused"}'
    ),
    "main could not be reached: connection refused"
  );
  assert.equal(
    errorText('Error: {"error":{"message":"the proxy answered 500"}}'),
    "the proxy answered 500"
  );
  assert.equal(
    errorText(
      '{"iii-effect":1,"origin":"gateway::accounts::list","failure":{"_tag":"InstanceUnreachable","instance":"main","reason":"connection refused"}}'
    ),
    "main: connection refused"
  );
  assert.equal(
    errorText(
      '{"iii-effect":1,"origin":"gateway::accounts::list","redacted":true,"code":"InstanceUnreachable","failure":{"_tag":"InstanceUnreachable","next":"retry"},"reference":"0123456789abcdef0123456789abcdef"}'
    ),
    "Instance unreachable"
  );
  assert.equal(
    errorText('{"failure":{"_tag":"KeyUnavailable"}}'),
    "Key unavailable"
  );
  assert.equal(errorText("plain words"), "plain words");
  assert.equal(errorText("   "), "Couldn't update");
  const long = errorText(`{"message":"${"x".repeat(400)}"}`);
  assert.ok(long !== null && long.length === 160 && long.endsWith("…"));
});

test("a redacted failure shows its tag, never a withheld message or field", () => {
  const sentinel = "SENTINEL-PRIVATE-9483";
  const text = errorText(
    JSON.stringify({
      "iii-effect": 1,
      code: "PrivateAnswer",
      failure: {
        _tag: "PrivateAnswer",
        account_id: sentinel,
        message: sentinel,
      },
      origin: "gateway::private-read",
      redacted: true,
    })
  );
  assert.equal(text, "Private answer");
  assert.doesNotMatch(text ?? "", new RegExp(sentinel, "u"));
});
