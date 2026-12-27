// A note too long for one message arrives in parts, with every word of it, up to a length no note has.
import assert from "node:assert/strict";

import { test } from "vitest";

import { inParts } from "../src/note-parts.ts";

/** The words of the parts as one text again. */
const joined = (parts: readonly string[]) =>
  parts.map((part, at) => (at === 0 ? part : part.slice(2))).join(" ");

test("a note that fits is sent as it is", () => {
  for (const text of ["hi", " \n hi ", "x".repeat(4000)]) {
    assert.deepEqual(inParts(text), [text]);
  }
});

test("a longer one keeps every word, in messages every network takes", () => {
  const words = Array.from({ length: 1500 }, (_, at) => `word${at}`);
  const text = words.join(" ").repeat(2).slice(0, 19_900).trim();
  const parts = inParts(text);
  assert.ok(parts.length > 1 && parts.length <= 10);
  assert.ok(parts.every((part) => part.length <= 4000));
  assert.equal(joined(parts), text);
});

test("space around a long note makes no message of its own", () => {
  const text = "x".repeat(4000);
  assert.deepEqual(inParts(`${text}\n`), [text]);
  assert.deepEqual(inParts(`${" ".repeat(5000)}hello`), ["hello"]);
});

test("a part ends after a line where one is near, and never begins with a bridge's order", () => {
  const text = `${"a".repeat(3000)}\n!wa logout ${"b ".repeat(1000)}`;
  const [first, second = ""] = inParts(text);
  assert.equal(first, "a".repeat(3000));
  assert.ok(second.startsWith("… !wa logout b"));
});

test("a character of two halves is never cut in two", () => {
  const parts = [4000, 40_000].flatMap((many) =>
    inParts(`a${"😀".repeat(many)}`)
  );
  assert.ok(parts.length > 2);
  for (const part of parts) {
    assert.ok(part.isWellFormed());
    assert.ok(part.length <= 4000);
  }
});

test("of one that is far too long the middle is left out, and its end, where a link stands, arrives", () => {
  for (const text of [
    `begin ${"word ".repeat(20_000)}https://example.org/end`,
    `begin${"x".repeat(100_000)}https://example.org/end`,
  ]) {
    const parts = inParts(text);
    assert.ok(parts.length <= 10, String(parts.length));
    assert.ok(parts.every((part) => part.length <= 4000));
    assert.ok(parts.at(0)?.startsWith("begin") === true);
    assert.ok(parts.at(-1)?.endsWith("https://example.org/end") === true);
    assert.ok(parts.join("").includes("the middle of this note is left out"));
  }
});
