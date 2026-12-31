// When a search can be relied on to know everybody: Google's cache was filled some seconds ago, and not
// so long ago that it is old.
import assert from "node:assert/strict";

import { test } from "vitest";

import { askedAt } from "../src/search-cache.ts";

test("a search is relied on some seconds after the first, and no more after a pause", () => {
  const cache = new Map<
    string,
    { readonly filled: number; readonly last: number }
  >();
  const second = 1000;
  const minute = 60 * second;
  const ready = [
    0,
    second,
    4 * second,
    6 * second,
    9 * minute,
    25 * minute,
  ].map((at) => askedAt(cache, "work", at));
  assert.deepEqual(ready, [false, false, false, true, true, false]);
  assert.equal(askedAt(cache, "home", 6 * second), false);
});
