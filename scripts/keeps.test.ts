// The rule that a write which sounds like a deletion says why nothing is lost for good, and the
// list of those from before it, which only shrinks.
import assert from "node:assert/strict";

import { test } from "vitest";

import { deletingWord, keepsProblems } from "./keeps.ts";
import type { ActsFor } from "./on-behalf.ts";

const fn = (id: string, fields: Partial<ActsFor> = {}): ActsFor => ({
  approvedBy: undefined,
  calledBy: undefined,
  callers: undefined,
  describes: false,
  errors: "",
  event: false,
  id,
  keeps: undefined,
  name: "it",
  onBehalf: "nobody_else",
  readOnly: false,
  refuses: undefined,
  ...fields,
});

test("a name sounds like a deletion by a whole word of it, never by its worker's name", () => {
  for (const [id, word] of [
    ["shop::items::remove", "remove"],
    ["shop::notes::find-replace", "replace"],
    ["shop::trash::empty", "trash"],
    ["shop::accounts::web-discard", "discard"],
    ["shop::reset", "reset"],
  ] as const) {
    assert.equal(deletingWord(id), word, id);
  }
  for (const id of [
    "shop::items::create",
    "shop::removed::list",
    "shop::presets::save",
    "trash::items::add",
  ]) {
    assert.equal(deletingWord(id), undefined, id);
  }
});

test("a nobody_else write that sounds like one says why nothing is lost", () => {
  const [problem, ...more] = keepsProblems([fn("shop::items::remove")]);
  assert.deepEqual(more, []);
  assert.match(
    problem ?? "",
    /^shop::items::remove sounds as if it takes something away \("remove"\) .* Fix: keeps: .* or onBehalf: "deletes_for_good"/u
  );
  assert.deepEqual(
    keepsProblems([
      fn("shop::items::remove", { keeps: "It can be added again" }),
    ]),
    []
  );
});

test("a read, an event, another mark and an unmarked write need no such sentence", () => {
  assert.deepEqual(
    keepsProblems([
      fn("shop::trash::list", { onBehalf: undefined, readOnly: true }),
      fn("shop::on-remove", { event: true }),
      fn("shop::items::delete", { onBehalf: "deletes_for_good" }),
      fn("shop::shares::remove", { onBehalf: "sends" }),
      // Listed under scripts/on-behalf until it is marked.
      fn("shop::old::delete", { onBehalf: undefined }),
    ]),
    []
  );
});
