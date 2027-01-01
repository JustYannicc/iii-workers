// The message identifies the waiting question by its full number.
import assert from "node:assert/strict";

import { Exit, Schema } from "effect";
import { test } from "vitest";

import { QuestionNumber, QuestionOpen } from "../src/tool-failures.ts";

const NUMBER = "q_0123456789abcdef0123456789abcdef";

test("a waiting question's sentence has its number whole, exactly once", () => {
  const { message } = new QuestionOpen({ number: NUMBER, service: "Gmail" });
  assert.deepEqual(message.match(/q_[\da-f]+/gu), [NUMBER]);
  // Of this call alone: what the function did before it is not its to say.
  assert.match(message, /This isn't done yet/u);
  assert.doesNotMatch(message, /nothing/iu);
});

test("a question waits under 128 random bits and nothing shorter or countable", () => {
  const reads = Schema.decodeUnknownExit(QuestionNumber);
  assert.ok(Exit.isSuccess(reads(NUMBER)));
  for (const wrong of [7, "7", "q_7", NUMBER.toUpperCase(), `${NUMBER}0`]) {
    assert.ok(Exit.isFailure(reads(wrong)), String(wrong));
  }
});
