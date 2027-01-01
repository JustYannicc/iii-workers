// The replies in a thread of comments: Confluence lists a page's comments without them, so each list
// reads them too, and says where it may not have all of them.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  createComment,
  createInlineComment,
  listComments,
  listInlineComments,
} from "../src/contracts.ts";
import { MOST_LOOKS } from "../src/replies.ts";
import type { StoredReply } from "./fake-confluence.ts";
import { ok, worker } from "./harness.ts";

const page = {
  id: "1001",
  names: { space: "Engineering", title: "Release plan" },
};
const reply = (
  id: string,
  minute: number,
  body = `Reply ${id}`
): StoredReply => ({
  at: `2026-12-02T10:${String(minute).padStart(2, "0")}:00.000Z`,
  body: `<p>${body}</p>`,
  id,
});

/** How many requests read comments: a call also asks which site the account has. */
const reads = (
  sent: readonly { readonly method: string; readonly path: string }[]
) =>
  sent.filter(
    ({ method, path }) => method === "GET" && path.includes("-comments")
  ).length;

test("a footer comment comes with every reply in its thread, those to a reply too, oldest first", async () => {
  const { approved, confluence, run, sent } = worker();
  const first = ok(
    await approved(createComment, { ...page, text: "Ship on Friday?" })
  );
  ok(await approved(createComment, { ...page, text: "Typo fixed" }));
  confluence.replies.set(first.id, [
    reply("5001", 1, "No"),
    reply("5002", 9, "Monday then"),
  ]);
  confluence.replies.set("5001", [reply("5003", 5, "Why not?")]);
  const before = reads(sent);
  const { comments, next_cursor } = ok(
    await run(call(listComments, { id: page.id }))
  );
  assert.equal(next_cursor, null);
  assert.deepEqual(
    comments.map(({ replies, replies_complete, text }) => [
      text,
      replies.map((one) => [one.in_reply_to, one.text]),
      replies_complete,
    ]),
    [
      [
        "Ship on Friday?",
        [
          [first.id, "No"],
          ["5001", "Why not?"],
          [first.id, "Monday then"],
        ],
        true,
      ],
      ["Typo fixed", [], true],
    ]
  );
  // One request for the page's comments, and one for each of the two comments and three replies.
  assert.equal(reads(sent) - before, 6);
});

test("an inline comment comes with its thread too", async () => {
  const { approved, confluence, run } = worker();
  const added = ok(
    await approved(createInlineComment, {
      ...page,
      selection: "Ship",
      text: "Who tells?",
    })
  );
  confluence.replies.set(added.id, [reply("5001", 1, "I do")]);
  const { comments } = ok(await run(call(listInlineComments, { id: page.id })));
  assert.deepEqual(
    comments.map(({ replies, replies_complete, selection }) => [
      selection,
      replies.map((one) => one.text),
      replies_complete,
    ]),
    [["Ship", ["I do"], true]]
  );
});

test("a thread longer than what is read at once says that there may be more", async () => {
  const { approved, confluence, run } = worker();
  const long = ok(await approved(createComment, { ...page, text: "Long" }));
  const short = ok(await approved(createComment, { ...page, text: "Short" }));
  confluence.replies.set(
    long.id,
    Array.from({ length: 101 }, (_, index) =>
      reply(String(6000 + index), index % 60)
    )
  );
  confluence.replies.set(short.id, [reply("7001", 1)]);
  const { comments } = ok(await run(call(listComments, { id: page.id })));
  assert.deepEqual(
    comments.map(({ replies, replies_complete }) => [
      replies.length,
      replies_complete,
    ]),
    // Both first levels are read before any reply is asked for its own.
    [
      [100, false],
      [1, false],
    ]
  );
});

test("one call looks for replies to no more comments than it says", async () => {
  const { approved, confluence, run, sent } = worker();
  const first = ok(await approved(createComment, { ...page, text: "Chain" }));
  let above = first.id;
  for (let depth = 0; depth < MOST_LOOKS + 5; depth += 1) {
    confluence.replies.set(above, [reply(String(8000 + depth), depth % 60)]);
    above = String(8000 + depth);
  }
  const before = reads(sent);
  const { comments } = ok(await run(call(listComments, { id: page.id })));
  assert.equal(comments[0]?.replies.length, MOST_LOOKS);
  assert.equal(comments[0]?.replies_complete, false);
  assert.equal(reads(sent) - before, 1 + MOST_LOOKS);
});
