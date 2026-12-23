import assert from "node:assert/strict";

import { test } from "vitest";

import { Once } from "../src/decide/once.ts";

const FIVE_MINUTES = 5 * 60_000;

test("a value counts once, and for less than five minutes", () => {
  const values = new Once<string>();
  const first = values.issue("first", 0);
  assert.equal(values.take(first, FIVE_MINUTES - 1), "first");
  assert.equal(values.take(first, FIVE_MINUTES - 1), undefined);
  const late = values.issue("late", 0);
  assert.equal(values.take(late, FIVE_MINUTES), undefined);
  // Asked for too late, it is gone, whatever the clock says next.
  assert.equal(values.take(late, 0), undefined);
});

test("many open values push out the oldest, never the newest", () => {
  const values = new Once<number>();
  const tokens = Array.from({ length: 201 }, (_, index) =>
    values.issue(index, 0)
  );
  assert.equal(values.take(tokens[0] ?? "", 1), undefined);
  assert.equal(values.take(tokens[1] ?? "", 1), 1);
  assert.equal(values.take(tokens[200] ?? "", 1), 200);
});
