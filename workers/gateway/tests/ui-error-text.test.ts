import assert from "node:assert/strict";
import { test } from "node:test";

import { errorText } from "../ui/src/error-text.ts";

await test("a failed read shows the SDK envelope's message, short, never the raw JSON", () => {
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
    errorText('{"failure":{"_tag":"KeyUnavailable"}}'),
    "Key unavailable"
  );
  assert.equal(errorText("plain words"), "plain words");
  assert.equal(errorText("   "), "Couldn't update");
  const long = errorText(`{"message":"${"x".repeat(400)}"}`);
  assert.ok(long !== null && long.length === 160 && long.endsWith("…"));
});
