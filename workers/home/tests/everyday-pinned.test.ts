// The everyday defaults are pinned to a reviewed copy (tests/everyday.reviewed.json): a new
// entry, a wider range or a new data key is a change in both places, so it is seen.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Schema } from "effect";

import { EVERYDAY, Everyday } from "../src/everyday.ts";

const reviewed = Schema.decodeUnknownSync(Schema.Array(Everyday))(
  JSON.parse(
    readFileSync(new URL("everyday.reviewed.json", import.meta.url), "utf-8")
  )
);

await test("the everyday defaults are the reviewed copy, entry by entry and key by key", () => {
  assert.deepEqual(
    EVERYDAY.map((entry) => entry.action),
    reviewed.map((entry) => entry.action),
    "the same actions, in the same order"
  );
  for (const [at, entry] of EVERYDAY.entries()) {
    const copy = reviewed[at];
    assert.deepEqual(
      Object.keys(entry.data).toSorted(),
      Object.keys(copy?.data ?? {}).toSorted(),
      `${entry.action}: the same data keys`
    );
    assert.deepEqual(
      entry,
      copy,
      `${entry.action}: the same values and conditions`
    );
  }
});
