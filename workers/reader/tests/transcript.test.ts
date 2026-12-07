import assert from "node:assert/strict";
import { test } from "node:test";

import { slice } from "../src/reading.ts";
import { clock, transcript } from "../src/transcript.ts";

await test("a transcript breaks into paragraphs at pauses, with times when asked", () => {
  const said = transcript([
    { end: 2, start: 0, text: "One." },
    { end: 4, start: 2, text: "Two." },
    { end: 3700, start: 3661, text: "Three." },
  ]);
  assert.equal(said.text, "One. Two.\n\nThree.");
  assert.equal(said.timedText, "[0:00] One. Two.\n\n[1:01:01] Three.");
  assert.equal(clock(75), "1:15");
});

await test("a long text is cut at a line end and says where to read on", () => {
  const text = `${"a".repeat(90)}\n${"b".repeat(50)}`;
  const first = slice(text, 0, 100);
  assert.equal(first.text, `${"a".repeat(90)}\n`);
  assert.equal(first.nextOffset, 91);
  const rest = slice(text, first.nextOffset ?? 0, 100);
  assert.equal(rest.text, "b".repeat(50));
  assert.equal(rest.nextOffset, null);
  // No line end near the cut: cut where the limit is.
  assert.equal(slice("c".repeat(300), 0, 100).nextOffset, 100);
  assert.deepEqual(slice("short", 99, 100), { nextOffset: null, text: "" });
  // A line end exactly at the limit does not push the answer past it.
  assert.equal(
    slice(`${"d".repeat(99)}\n${"e".repeat(50)}`, 0, 99).text.length,
    99
  );
});
