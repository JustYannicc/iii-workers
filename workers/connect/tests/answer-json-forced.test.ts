// The check iii-effect turns on later (forceKeyGuard) reaches connect's reader of answers, which
// asks the runtime's check at each read: a file of its own, since the check is never turned off.
import assert from "node:assert/strict";

import { forceKeyGuard } from "iii-effect";
import { test } from "vitest";

import { namesReadAsWritten, readAnswerJson } from "../src/answer-json.ts";

test("once the check is turned on, an answer naming a field with a backslash is refused", () => {
  forceKeyGuard();
  assert.equal(namesReadAsWritten(), false);
  assert.deepEqual(readAnswerJson('{"a\\\\b":1}'), { unread: "untrusted" });
  assert.deepEqual(readAnswerJson('{"ab":1}'), { json: { ab: 1 } });
});
