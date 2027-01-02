// Paging through chats while new messages move them: none is missed.
import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import type { Chat } from "messages/backend";
import { test } from "vitest";

import { pageOfChats } from "../src/chat-pages.ts";

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();

const chat = (id: string, minute?: number): Chat => ({
  account: "whatsapp:1",
  id,
  kind: "direct",
  ...(minute !== undefined && { last_activity: at(minute) }),
  network: "WhatsApp",
  participant_count: 2,
  participants: [],
  title: id,
  unread_count: 0,
});

const page = (chats: readonly Chat[], cursor: string | undefined, most = 2) => {
  const { chats: given, older } = Effect.runSync(
    pageOfChats(chats, cursor, most)
  );
  return { ids: given.map(({ id }) => id), older };
};

const FIVE = [
  chat("a", 1),
  chat("b", 2),
  chat("c", 3),
  chat("d", 4),
  chat("e"),
];

test("pages are newest first, one of no time last, and the last says there is no more", () => {
  const first = page(FIVE, undefined);
  const second = page(FIVE, first.older);
  const third = page(FIVE, second.older);
  assert.deepEqual(
    [first.ids, second.ids, third.ids],
    [["d", "c"], ["b", "a"], ["e"]]
  );
  assert.equal(third.older, undefined);
  assert.deepEqual(page([], undefined), { ids: [], older: undefined });
});

test("chats of the same moment are each given once", () => {
  const same = ["a", "b", "c", "d", "e"].map((id) => chat(id, 1));
  const first = page(same, undefined);
  const second = page(same, first.older);
  const third = page(same, second.older);
  assert.deepEqual([...first.ids, ...second.ids, ...third.ids].toSorted(), [
    "a",
    "b",
    "c",
    "d",
    "e",
  ]);
});

test("a chat that gets a message before it was given comes at the end, one page at a time", () => {
  const first = page(FIVE, undefined);
  const moved = [
    chat("a", 10),
    chat("b", 11),
    chat("c", 12),
    chat("d", 4),
    chat("e"),
  ];
  const second = page(moved, first.older);
  const third = page(moved, second.older);
  // What was not given yet, then what is newer than the paging's start, oldest first.
  assert.deepEqual(
    [second.ids, third.ids],
    [
      ["e", "a"],
      ["b", "c"],
    ]
  );
  assert.equal(third.older, undefined);
});

test("a message that comes on the last page is still ahead", () => {
  const start = page(FIVE, undefined, 4);
  const moved = [
    chat("a", 10),
    chat("b", 11),
    chat("c", 3),
    chat("d", 4),
    chat("e"),
  ];
  const second = page(moved, start.older, 2);
  const third = page(
    [chat("a", 10), chat("b", 13), chat("c", 12)],
    second.older,
    2
  );
  assert.deepEqual(
    [second.ids, third.ids],
    [
      ["e", "a"],
      ["c", "b"],
    ]
  );
  assert.equal(third.older, undefined);
});

test("a chat that is gone meanwhile costs no other one its place", () => {
  const first = page(FIVE, undefined);
  const second = page(
    FIVE.filter(({ id }) => id !== "d" && id !== "c"),
    first.older
  );
  assert.deepEqual(second.ids, ["b", "a"]);
});

test("a cursor of the version before, a count, goes on from there, and any other is refused", () => {
  assert.deepEqual(page(FIVE, "2").ids, ["b", "a"]);
  const refused = Effect.runSync(Effect.result(pageOfChats(FIVE, "x", 2)));
  assert.ok(Result.isFailure(refused));
  assert.equal(refused.failure.status, 400);
});
