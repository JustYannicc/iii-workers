// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Trello.
import assert from "node:assert/strict";

import { Schema } from "effect";
import type { AnySpec } from "iii-effect/contract";
import { test } from "vitest";

const exported: readonly unknown[] = Object.values(
  await import("../src/contracts.ts")
);
const writes = exported.filter(
  (value): value is AnySpec =>
    typeof value === "object" &&
    value !== null &&
    "onBehalf" in value &&
    "id" in value &&
    // The engine puts fields of its own into what it hands an observer.
    value.id !== "trello::on-account-removed"
);

const board = { board_id: "b1", board_name: "Roadmap" };
const card = { board_name: "Roadmap", card_id: "c1", card_name: "Report" };
const named = { id: "i1", name_now: "To do" };
const seen = { to_public_board: false, to_workspace_board: false };
const toList = {
  to_board_name: "Home",
  to_list_id: "l1",
  to_list_name: "Next",
};
const comment = { ...card, author: "Ada", id: "m1", starts_with: "Hello" };
const url = "https://example.com/a";

/** A call each write takes, by its id. */
const calls = new Map<string, object>([
  ["trello::attachments::create", { ...card, ...seen, url }],
  ["trello::attachments::create-on-own-board", { card_id: "c1", url }],
  ["trello::attachments::delete", { ...card, ...named }],
  ["trello::board-members::invite", { ...board, email: "ada@example.com" }],
  ["trello::board-members::remove", { ...board, username: "ada" }],
  ["trello::boards::archive-shared", { ...board, visibility_now: "org" }],
  ["trello::boards::create", { name: "Roadmap" }],
  ["trello::boards::delete", board],
  [
    "trello::boards::move",
    {
      ...board,
      visibility_now: "private",
      workspace_id: "w1",
      workspace_name: "Home",
    },
  ],
  ["trello::boards::reopen", board],
  [
    "trello::boards::set-visibility",
    {
      ...board,
      visibility: "org",
      visibility_now: "private",
      workspace_name: "Home",
    },
  ],
  ["trello::boards::update", { board_id: "b1", closed: true }],
  [
    "trello::cards::copy",
    { ...card, ...seen, ...toList, to_another_board: true },
  ],
  ["trello::cards::create", { list_id: "l1", name: "Report" }],
  ["trello::cards::delete", card],
  ["trello::cards::move", { ...card, ...seen, ...toList }],
  [
    "trello::cards::set-members",
    { ...card, taken_off: [], usernames: ["ada"] },
  ],
  ["trello::cards::unwatch", { watch_id: "w1" }],
  [
    "trello::cards::watch",
    {
      expires_at: "2026-12-30T12:00:00Z",
      thing: { card_id: "c1" },
      watch_id: "w1",
    },
  ],
  ["trello::cards::watch-look", {}],
  ["trello::cards::update", { closed: true, id: "c1" }],
  ["trello::check-items::create", { checklist_id: "k1", name: "Milk" }],
  ["trello::check-items::delete", { ...card, ...named }],
  ["trello::check-items::update", { card_id: "c1", checked: true, id: "i1" }],
  ["trello::check-items::update-telling", { ...card, ...named, name: "@ada" }],
  ["trello::checklists::create", { card_id: "c1", name: "Shopping" }],
  ["trello::checklists::delete", { ...card, ...named }],
  ["trello::comments::create", { ...card, ...seen, text: "Hello" }],
  ["trello::comments::delete", comment],
  ["trello::comments::update", { ...comment, text: "Hello again" }],
  ["trello::labels::create", { board_id: "b1", color: null, name: "Late" }],
  [
    "trello::labels::delete",
    { ...named, board_name: "Roadmap", color_now: null },
  ],
  ["trello::labels::update", { id: "i1", name: "Late" }],
  ["trello::lists::create", { board_id: "b1", name: "Next" }],
  [
    "trello::lists::move",
    {
      ...named,
      ...seen,
      board_name: "Roadmap",
      to_board_id: "b2",
      to_board_name: "Home",
    },
  ],
  ["trello::lists::update", { closed: true, id: "l1" }],
]);

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    writes.map(({ id }) => id).toSorted(),
    [...calls.keys()].toSorted()
  );
  for (const { id, input } of writes) {
    const take = Schema.decodeUnknownSync(input);
    take(calls.get(id));
    assert.throws(
      () => take({ ...calls.get(id), not_a_field: "Later" }),
      /it takes no field not_a_field/u,
      id
    );
  }
});
