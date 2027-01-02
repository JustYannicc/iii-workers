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

/** A page, the homeserver saying that `changed` changed since the first one. */
const page = (
  chats: readonly Chat[],
  cursor: string | undefined,
  most = 2,
  changed: readonly string[] = []
) => {
  const { chats: given, older } = Effect.runSync(
    pageOfChats(
      chats,
      { cursor, most },
      {
        changedSince: (token) => {
          assert.equal(token, "first");
          return Effect.succeed(new Set(changed));
        },
        token: cursor === undefined ? "first" : "later",
      }
    )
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

test("the chats that changed since the first page come last, each once, however often they change", () => {
  const first = page(FIVE, undefined);
  const moved = [
    chat("a", 10),
    chat("b", 11),
    chat("c", 12),
    chat("d", 4),
    chat("e"),
  ];
  const second = page(moved, first.older, 2, ["a", "b", "c"]);
  assert.deepEqual(second.ids, ["e", "c"]);
  // They go on changing: what is left was settled, so the paging ends.
  const again = [
    chat("a", 21),
    chat("b", 20),
    chat("c", 22),
    chat("d", 23),
    chat("e", 24),
  ];
  const third = page(again, second.older, 1);
  const fourth = page(again, third.older, 1);
  assert.deepEqual([third.ids, fourth.ids], [["b"], ["a"]]);
  assert.equal(fourth.older, undefined);
});

test("a chat that moves between two already given is not missed", () => {
  const first = page(FIVE, undefined, 3);
  const second = page(
    [chat("a", 3), chat("b", 2), chat("c", 3), chat("d", 4), chat("e")],
    first.older,
    3,
    ["a"]
  );
  assert.deepEqual(second.ids, ["e", "a"]);
});

test("a chat that is gone meanwhile costs no other one its place", () => {
  const first = page(FIVE, undefined);
  const second = page(
    FIVE.filter(({ id }) => id !== "d" && id !== "c"),
    first.older
  );
  assert.deepEqual(second.ids, ["b", "a"]);
});

test("a count, the cursor of the version before, is paged by to its end, and any other cursor is refused", () => {
  const same = ["a", "b", "c"].map((id) => chat(id, 1));
  const second = page(same, "1", 1);
  const third = page(same, second.older, 1);
  assert.deepEqual([second.ids, third.ids], [["b"], ["c"]]);
  assert.equal(third.older, undefined);
  const refused = Effect.runSync(
    Effect.result(
      pageOfChats(
        FIVE,
        { cursor: "x", most: 2 },
        {
          changedSince: () => Effect.succeed(new Set<string>()),
          token: "first",
        }
      )
    )
  );
  assert.ok(Result.isFailure(refused));
  assert.equal(refused.failure.status, 400);
});
