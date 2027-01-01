// The list of the feeds' books, short enough for an agent and some at a time, and one book whole.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { test } from "vitest";

import { mintTokenLive } from "../src/books.ts";
import { getBook, listBooks, mintToken, NotInFeed } from "../src/contracts.ts";
import type { Book, Entry } from "../src/contracts.ts";
import { getBookLive, listBooksLive } from "../src/listed.ts";
import { settings } from "../src/settings.ts";
import { change, SCOPE } from "../src/store.ts";

const PRIVATE = "https://localhost:8443";

const worker = serve(getBookLive, listBooksLive, mintTokenLive).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      settings.of({
        account: "",
        checkEveryMinutes: 60,
        copy: "new",
        importBuckets: ["media"],
        parallelCopies: 2,
        privateAddress: PRIVATE,
        title: "Audiobooks",
        waitSeconds: 20,
      }),
      keyValueStore({ scope: SCOPE })
    )
  ),
  Layer.provideMerge(testLayer())
);

const asinOf = (index: number) => `B${String(index).padStart(9, "0")}`;

/** A book in parts, one file per chapter, as one brought over from another server is. */
const inParts = (asin: string, parts: number): Book => ({
  added_at: "2026-01-01T00:00:00Z",
  asin,
  authors: ["Ada Author", "Zoë Writer"],
  chapters: [],
  cover: { bucket: "audiobooks", key: `books/${asin}/cover.jpg` },
  files: Array.from({ length: parts }, (_each, index) => ({
    bucket: "audiobooks",
    bytes: 18_000_000,
    content_type: "audio/mpeg",
    duration_ms: 1_200_000,
    key: `books/${asin}/${String(index).padStart(3, "0")}.mp3`,
    title: `Chapter ${index + 1}: A Stand-in Title`,
  })),
  narrators: ["Ned Narrator"],
  summary: "A stand-in summary of a book. ".repeat(30),
  title: `The Long and Winding Title of Stand-in Book ${asin}: A Novel`,
});

const ready = (book: Book): Entry => ({
  asin: book.asin,
  book,
  status: "ready",
  title: book.title,
  tried_at: "2026-01-01T00:00:00Z",
});

const keep = (entries: readonly Entry[]) =>
  Effect.forEach(entries, (each) => change(each.asin, () => each), {
    discard: true,
  });

/** What tools drop or cut: an answer of more than about 100 KB. */
const MOST_BYTES = 100_000;

test("a whole library of long books is listed in answers an agent is given whole, each book once", async () => {
  const books = Array.from({ length: 80 }, (_each, index) =>
    ready(inParts(asinOf(index + 1), 30))
  );
  const { first, rest, whole } = await Effect.runPromise(
    Effect.gen(function* listing() {
      yield* keep(books);
      const one = yield* call(listBooks, {});
      // One that joins meanwhile moves no other: none is missed or listed twice.
      yield* keep([ready(inParts("A000000001", 1))]);
      assert.ok(one.next_cursor !== null);
      return {
        first: one,
        rest: yield* call(listBooks, { cursor: one.next_cursor }),
        whole: yield* call(listBooks, { limit: 100 }),
      };
    }).pipe(Effect.provide(worker))
  );
  assert.ok(JSON.stringify(books).length > 2 * MOST_BYTES);
  for (const answer of [first, rest, whole]) {
    assert.ok(JSON.stringify(answer).length < MOST_BYTES / 1.5);
  }
  assert.deepEqual([first.books.length, first.total], [50, 80]);
  assert.deepEqual(
    [...first.books, ...rest.books].map(({ asin }) => asin),
    books.map(({ asin }) => asin)
  );
  assert.equal(rest.next_cursor, null);
  assert.deepEqual(
    [whole.books.length, whole.total, whole.next_cursor],
    [81, 81, null]
  );
});

test("the list says how many chapters a book has and how long it plays, in parts or in one file", async () => {
  const parts = inParts(asinOf(1), 3);
  const one: Book = {
    ...inParts(asinOf(2), 1),
    chapters: [
      { length_ms: 3_600_000, start_ms: 0, title: "One" },
      { length_ms: 1_800_000, start_ms: 3_600_000, title: "Two" },
    ],
    files: inParts(asinOf(2), 1).files.map(
      ({ duration_ms: _length, ...file }) => file
    ),
  };
  const unknown: Book = { ...one, asin: asinOf(3), chapters: [] };
  const { books } = await Effect.runPromise(
    keep([
      ready(parts),
      ready(one),
      ready(unknown),
      { asin: asinOf(4), status: "copying", title: "Under way" },
    ]).pipe(Effect.andThen(call(listBooks, {})), Effect.provide(worker))
  );
  assert.deepEqual(
    books.map(({ chapters, length_ms }) => [chapters, length_ms]),
    [
      [3, 3_600_000],
      [2, 5_400_000],
      [1, undefined],
      [undefined, undefined],
    ]
  );
  assert.deepEqual(books[0]?.authors, parts.authors);
  assert.equal(books[0]?.feed, `${PRIVATE}/audiobooks/books/${asinOf(1)}/feed`);
});

test("one book is read whole, without its feed's address or anything of its token", async () => {
  const book = inParts(asinOf(1), 3);
  const { minted, missing, read } = await Effect.runPromise(
    Effect.gen(function* reading() {
      yield* keep([ready(book)]);
      return {
        minted: yield* call(mintToken, { asin: book.asin }),
        missing: yield* Effect.flip(call(getBook, { asin: asinOf(9) })),
        read: yield* call(getBook, { asin: book.asin }),
      };
    }).pipe(Effect.provide(worker))
  );
  assert.deepEqual(read, ready(book));
  const spoken = JSON.stringify(read);
  for (const hidden of [PRIVATE, minted.token, minted.token_id]) {
    assert.ok(!spoken.includes(hidden));
  }
  assert.ok(missing instanceof NotInFeed);
});
