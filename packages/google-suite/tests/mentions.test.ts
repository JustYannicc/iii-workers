// The addresses a text names, and the texts in which one could be missed.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { allNamed, naming } from "../src/mentions.ts";

const takes = Schema.is(Schema.String.check(allNamed));

test("each address is named whole and once", () => {
  assert.equal(naming("nobody"), "");
  assert.equal(
    naming("+ada@example.com and bo.b@example.org. ada@example.com"),
    ', naming "+ada@example.com", "bo.b@example.org", "ada@example.com"'
  );
  assert.equal(
    naming("+ada@example.com+bob@example.org"),
    ', naming "+ada@example.com", "+bob@example.org"'
  );
});

test.each([
  "ada@localhost",
  '"a b"@example.com',
  "ada＠example.com",
  "ada@ex\u200Bample.com",
  "ada@münchen.example",
])("a text in which an address could be missed is refused: %s", (text) => {
  assert.equal(takes(text), false);
});
