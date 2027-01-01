// Several lists as one, and where the page after it goes on. GitLab's and Jira's tests have the rest.
import assert from "node:assert/strict";

import { test } from "vitest";

import { merged, nextOf, placeOf } from "../src/index.ts";
import type { Listing, Row } from "../src/index.ts";

const row = (key: string, at: string): Row => ({
  at,
  id: key,
  item: {
    account: "home",
    created_at: at,
    host: "example.com",
    id: key,
    key,
    kind: "issue",
    label: key,
    provider: "example",
    scope: "shop",
    state: { category: "open" },
    title: key,
    updated_at: at,
    url: `https://example.com/${key}`,
    waits_for: null,
  },
});
const at = (second: number) =>
  `2026-12-20T10:00:${String(second).padStart(2, "0")}.000Z`;

test("two lists are one, each item once, and the next page goes on after it", () => {
  const input: Listing = { limit: 2 };
  const lists = [
    { more: false, rows: [row("a", at(9)), row("c", at(5))] },
    { more: false, rows: [row("a", at(9)), row("b", at(7)), row("d", at(5))] },
  ];
  const first = merged(input, undefined, lists);
  assert.deepEqual(
    first.items.map(({ id }) => id),
    ["a", "b"]
  );
  const cursor = nextOf(input, first);
  assert.ok(cursor !== undefined);
  const place = placeOf({ ...input, cursor });
  assert.ok(place !== undefined && "at" in place);
  const second = merged(input, place, lists);
  assert.deepEqual(
    second.items.map(({ id }) => id),
    ["c", "d"]
  );
  assert.equal(nextOf(input, second), undefined);
});

test("a list that has more than it gave holds the others back", () => {
  const { items, more } = merged({}, undefined, [
    { more: true, rows: [row("a", at(9))] },
    { more: false, rows: [row("b", at(7))] },
  ]);
  // Something newer than b may still come.
  assert.deepEqual(
    items.map(({ id }) => id),
    ["a"]
  );
  assert.equal(more, true);
});

test("a cursor of another question, or none at all, is refused", () => {
  const input: Listing = { sort: "created" };
  const cursor = nextOf(
    input,
    merged({ ...input, limit: 1 }, undefined, [
      { more: false, rows: [row("a", at(9)), row("b", at(7))] },
    ])
  );
  for (const wrong of [
    { cursor, sort: "oldest" as const },
    { cursor: "nonsense" },
  ]) {
    const place = placeOf(wrong);
    assert.ok(place !== undefined && "code" in place);
    assert.equal(place.code, "invalid");
  }
});
