import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { importConversations, list, read, search } from "../src/contracts.ts";
import type { Incoming } from "../src/contracts.ts";
import {
  chats,
  dataDir,
  failure,
  offer,
  PRIVATE,
  run,
  SOURCE,
  value,
} from "./support.ts";

/** A folder whose index holds the made-up conversations. */
const imported = async () => {
  const folder = dataDir();
  offer(chats());
  await value(call(importConversations, { source: SOURCE }), { folder });
  return folder;
};

test("searches titles first, then messages, with a snippet and the message to read from", async () => {
  const folder = await imported();
  const titled = await value(call(search, { query: "sourdough" }), { folder });
  assert.equal(titled.retrieval, "words");
  assert.match(titled.note ?? "", /meaning is unavailable: it is off/u);
  assert.equal(titled.hits[0]?.conversationId, "conv-sourdough");
  assert.equal(titled.hits[0]?.source, SOURCE);
  assert.deepEqual(titled.hits[0]?.matchedBy, ["title", "words"]);
  assert.ok(titled.asOf !== null);
  const inMessage = await value(
    call(search, { mode: "words", query: "acetone" }),
    { folder }
  );
  assert.equal(inMessage.hits.length, 1);
  assert.equal(inMessage.hits[0]?.messageId, "a1");
  assert.match(inMessage.hits[0]?.snippet ?? "", /\*\*acetone\*\*/u);
  assert.equal(inMessage.note, null);
});

test("all words first, any word when none holds all; prefixes and accents match", async () => {
  const folder = await imported();
  const any = await value(
    call(search, { mode: "words", query: "invoice zebra" }),
    { folder }
  );
  assert.equal(any.hits[0]?.conversationId, "conv-taxes");
  assert.match(any.note ?? "", /No single message or title holds every word/u);
  const prefix = await value(call(search, { mode: "words", query: "chéw" }), {
    folder,
  });
  assert.equal(prefix.hits[0]?.conversationId, "conv-puppy");
  const nothing = await failure(call(search, { mode: "words", query: "?!" }), {
    folder,
  });
  assert.equal(nothing._tag, "NoWords");
});

test("one long chat does not crowd the others out of a search by words", async () => {
  const folder = dataDir();
  const [long] = chats();
  assert.ok(long !== undefined);
  const notes = Array.from({ length: 250 }, (_, index) => ({
    createdAt: Date.parse("2026-03-03T00:00:00Z") + index,
    id: `x${index}`,
    role: "user" as const,
    text: `starter note ${index}`,
  }));
  const others: Incoming[] = Array.from({ length: 5 }, (_, index) => ({
    archived: false,
    createdAt: Date.parse("2026-06-01T00:00:00Z") + index,
    id: `conv-other-${index}`,
    messages: [
      { createdAt: null, id: "m", role: "user", text: "a starter for jam" },
    ],
    title: `Jam ${index}`,
    updatedAt: Date.parse("2026-06-01T00:00:00Z") + index,
    url: null,
  }));
  offer([{ ...long, messages: [...long.messages, ...notes] }, ...others]);
  const found = await value(
    Effect.andThen(
      call(importConversations, { source: SOURCE }),
      call(search, { limit: 10, mode: "words", query: "starter" })
    ),
    { folder }
  );
  assert.equal(found.hits.length, 6);
});

test("dates are ISO 8601 only; a time without an offset is UTC", async () => {
  const folder = await imported();
  const refused = await Promise.all(
    ["1", "March 1", "2026-03-01 09:00", "hello 5", "2026-02-30"].map(
      async (given) => await failure(call(list, { after: given }), { folder })
    )
  );
  assert.deepEqual(
    refused.map((bad) => bad._tag),
    Array.from({ length: 5 }, () => "InvalidDate")
  );
  const after = await value(
    call(search, { after: "2026-04-01", mode: "words", query: "the" }),
    { folder }
  );
  assert.deepEqual(after.hits.map((hit) => hit.conversationId).toSorted(), [
    "conv-puppy",
    "conv-taxes",
  ]);
  // Far from UTC, so a time read in the host's zone would land 14 hours off.
  const zone = process.env.TZ;
  process.env.TZ = "Pacific/Kiritimati";
  try {
    const utc = await value(
      call(list, {
        after: "2026-09-20T07:30:05",
        before: "2026-09-20T07:30:01",
      }),
      { folder }
    );
    assert.deepEqual(
      utc.conversations.map((c) => c.conversationId),
      ["conv-puppy"]
    );
  } finally {
    if (zone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = zone;
    }
  }
});

test("lists newest first, a page at a time", async () => {
  const folder = await imported();
  const page = await value(call(list, { limit: 2 }), { folder });
  assert.equal(page.total, 3);
  assert.deepEqual(
    page.conversations.map((c) => c.conversationId),
    ["conv-puppy", "conv-taxes"]
  );
  assert.equal(page.nextOffset, 2);
  const listed = await value(call(list, { before: "2026-09-01" }), { folder });
  assert.deepEqual(
    listed.conversations.map((c) => c.conversationId),
    ["conv-taxes", "conv-sourdough"]
  );
});

test("reads a conversation in pages, or from a hit's message with its question", async () => {
  const folder = await imported();
  const first = await value(
    call(read, { conversationId: "conv-sourdough", limit: 3 }),
    { folder }
  );
  assert.deepEqual(
    first.messages.map((m) => m.id),
    ["q1", "a1", "q2"]
  );
  assert.equal(first.nextOffset, 3);
  assert.equal(first.messages[0]?.createdAt, "2026-03-02T08:00:01.000Z");
  const fromHit = await value(
    call(read, {
      conversationId: "conv-sourdough",
      fromMessage: "a2",
      source: SOURCE,
    }),
    { folder }
  );
  assert.deepEqual(
    fromHit.messages.map((m) => m.id),
    ["q2", "a2"]
  );
  assert.equal(fromHit.nextOffset, null);
  const missing = await failure(call(read, { conversationId: "conv-nope" }), {
    folder,
  });
  assert.equal(missing._tag, "NotFound");
  const otherSource = await failure(
    call(read, { conversationId: "conv-sourdough", source: "elsewhere" }),
    { folder }
  );
  assert.equal(otherSource._tag, "NotFound");
});

test("read weighs JSON, keeps whole messages together and continues inside a long one", async () => {
  const folder = dataDir();
  const [chat] = chats();
  assert.ok(chat);
  const texts = [
    "🌱".repeat(12_000),
    '"'.repeat(25_000),
    '🌱"'.repeat(40_000),
    "last",
  ];
  const messages = texts.map((text, index) => ({
    createdAt: null,
    id: `part-${index}`,
    role: "assistant" as const,
    text,
  }));
  offer([{ ...chat, messages }]);
  await value(call(importConversations, { source: SOURCE }), { folder });
  const page = async (offset: number, textOffset = 0) =>
    await value(call(read, { conversationId: chat.id, offset, textOffset }), {
      folder,
    });
  const first = await page(0);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.nextTextOffset, undefined);
  assert.deepEqual(first.messages, messages.slice(0, 1));
  const second = await page(1);
  assert.equal(second.nextOffset, 2);
  assert.deepEqual(second.messages, messages.slice(1, 2));
  type Part = Awaited<ReturnType<typeof page>>;
  const whole = async (
    part: Part,
    before = ""
  ): Promise<{ readonly last: Part; readonly text: string }> => {
    assert.ok(Buffer.byteLength(JSON.stringify(part)) <= 80_000);
    assert.equal(part.messages.length, 1);
    assert.equal(part.messages[0]?.id, "part-2");
    const piece = part.messages[0]?.text ?? "";
    assert.ok(piece !== "" && piece.isWellFormed());
    const text = before + piece;
    if (part.nextTextOffset === undefined) {
      return { last: part, text };
    }
    assert.equal(part.nextTextOffset, text.length);
    return await whole(await page(part.offset, part.nextTextOffset), text);
  };
  const third = await page(2);
  assert.ok(third.nextTextOffset !== undefined);
  const { last, text } = await whole(third);
  assert.equal(text, texts[2]);
  assert.equal(last.nextOffset, 3);
  const end = await page(3);
  assert.deepEqual(end.messages, messages.slice(3));
});

test("a message id larger than the page fails without returning an oversized answer", async () => {
  const folder = dataDir();
  const [chat] = chats();
  assert.ok(chat);
  offer([
    {
      ...chat,
      messages: [
        { createdAt: null, id: "x".repeat(81_000), role: "user", text: "ok" },
      ],
    },
  ]);
  await value(call(importConversations, { source: SOURCE }), { folder });
  const problem = await failure(call(read, { conversationId: chat.id }), {
    folder,
  });
  assert.equal(problem._tag, "PageTooLarge");
});

test("no wide event holds a title, a message or a query", async () => {
  const folder = dataDir();
  offer(chats());
  const { events } = await run(
    Effect.gen(function* everything() {
      yield* call(importConversations, { source: SOURCE });
      yield* call(search, { query: "nail polish remover" });
      yield* call(read, { conversationId: "conv-sourdough" });
      yield* call(list, {});
    }),
    { folder }
  );
  const written = JSON.stringify(events);
  for (const text of PRIVATE) {
    assert.equal(written.includes(text), false, text);
  }
  assert.ok(events.length >= 6);
});

test("search pages: each answer says where the next page starts, and the last says none", async () => {
  const folder = await imported();
  const page = async (offset: number) =>
    await value(
      call(search, { limit: 1, mode: "words", offset, query: "the" }),
      { folder }
    );
  const first = await page(0);
  const second = await page(first.nextOffset ?? -1);
  const third = await page(second.nextOffset ?? -1);
  assert.deepEqual(
    [first.nextOffset, second.nextOffset, third.nextOffset],
    [1, 2, null]
  );
  const seen = [first, second, third].map(
    (answer) => answer.hits[0]?.conversationId ?? ""
  );
  assert.deepEqual(
    seen.toSorted((a, b) => a.localeCompare(b)),
    ["conv-puppy", "conv-sourdough", "conv-taxes"]
  );
});
