import assert from "node:assert/strict";

import { Option, Schema } from "effect";
import { test } from "vitest";

import { toolContent } from "../src/tool-content.ts";

const decode = Schema.decodeUnknownOption(
  toolContent(Schema.Record(Schema.String, Schema.Json))
);

test("content is an object or one JSON encoding of an object", () => {
  const content = { parts: [1, false, null, { more: true }], text: "Hello" };
  assert.deepEqual(decode({ content }), Option.some({ content }));
  assert.deepEqual(
    decode({ content: JSON.stringify(content) }),
    Option.some({ content })
  );
});

test("anything else is unreadable, never empty", () => {
  for (const content of [
    undefined,
    null,
    false,
    1,
    [],
    "[]",
    "null",
    "1",
    "true",
    "words",
    '{"a":',
    JSON.stringify(JSON.stringify({ text: "Hello" })),
  ]) {
    assert.ok(Option.isNone(decode({ content })));
  }
  assert.ok(Option.isNone(decode({})));
});
