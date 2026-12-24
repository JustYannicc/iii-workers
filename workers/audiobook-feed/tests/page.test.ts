// The console page: what the list tells it (which feeds have an address, and from where one opens,
// never a token), and its state (ui/src/state.ts) read as atoms over an in-memory console client.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { call, serve, testLayer } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import { hashOf } from "../src/access.ts";
import { listBooksLive, mintTokenLive, revokeTokenLive } from "../src/books.ts";
import { listBooks, mintToken, revokeToken } from "../src/contracts.ts";
import type { ListedEntry } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { save, SCOPE } from "../src/store.ts";
import { arranged, detailsOf } from "../ui/src/books.ts";
import {
  books,
  closeAddress,
  EVERY_BOOK,
  makeAddress,
} from "../ui/src/state.ts";

const ASIN = "B0EXAMPLE1";
const FEED = { asin: ASIN, title: "The Quiet Harbour" };
const PRIVATE = "https://localhost:8443";

const book = (
  asin: string,
  title: string,
  added_at: string,
  more: Partial<NonNullable<ListedEntry["book"]>> = {}
): ListedEntry => ({
  asin,
  book: {
    added_at,
    asin,
    authors: ["Ada Author"],
    chapters: [],
    files: [
      { bucket: "media", bytes: 10, content_type: "audio/mp4", key: "k" },
    ],
    narrators: [],
    title,
    ...more,
  },
  has_token: false,
  status: "ready",
  title,
});

const HARBOUR = book(ASIN, FEED.title, "2026-01-01T00:00:00.000Z");
const CAFE = book("B0EXAMPLE2", "Café at Noon", "2026-03-01T00:00:00.000Z", {
  authors: ["Zoë Writer"],
});

const worker = (privateAddress: string) =>
  serve(listBooksLive, mintTokenLive, revokeTokenLive).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        settings.of({
          account: "",
          checkEveryMinutes: 60,
          copy: "new",
          parallelCopies: 2,
          privateAddress,
          title: "Audiobooks",
          waitSeconds: 20,
        }),
        keyValueStore({ scope: SCOPE })
      )
    ),
    Layer.provideMerge(testLayer())
  );

test("the list says which feeds have an address, and never a token or its hash", async () => {
  const { answers, minted } = await Effect.runPromise(
    Effect.gen(function* listing() {
      const { has_token: _said, ...entry } = HARBOUR;
      yield* save(entry);
      const before = yield* call(listBooks, {});
      const own = yield* call(mintToken, { asin: ASIN });
      const withOwn = yield* call(listBooks, {});
      const library = yield* call(mintToken, {});
      const withBoth = yield* call(listBooks, {});
      yield* call(revokeToken, { asin: ASIN });
      const after = yield* call(listBooks, {});
      return {
        answers: [before, withOwn, withBoth, after],
        minted: [own.token, library.token],
      };
    }).pipe(Effect.provide(worker(PRIVATE)))
  );
  assert.deepEqual(
    answers.map((answer) => [
      answer.books[0]?.has_token,
      answer.library_has_token,
    ]),
    [
      [false, false],
      [true, false],
      [true, true],
      [false, true],
    ]
  );
  const said = JSON.stringify(answers);
  for (const token of minted) {
    assert.ok(!said.includes(token));
    assert.ok(!said.includes(hashOf(token)));
  }
});

const reachAt = async (privateAddress: string) => {
  const { reach } = await Effect.runPromise(
    call(listBooks, {}).pipe(Effect.provide(worker(privateAddress)))
  );
  return reach;
};

test("the list says from where an address opens, by the private address set", async () => {
  assert.equal(await reachAt(""), "this_machine");
  assert.equal(await reachAt(PRIVATE), "private_network");
  assert.equal(await reachAt("https://books.example.com/"), "nowhere");
});

test("nothing can observe the making of an address, whose answer holds it", () => {
  assert.equal(mintToken.observable, false);
});

test("books are found by title or author without accents, newest first or by title", () => {
  const all = [HARBOUR, CAFE];
  const titles = (search: string, order: "newest" | "title") =>
    arranged(all, search, order).map(({ title }) => title);
  assert.deepEqual(titles("", "newest"), [CAFE.title, HARBOUR.title]);
  assert.deepEqual(
    titles("", "title"),
    [CAFE.title, HARBOUR.title].toSorted((a, b) => a.localeCompare(b))
  );
  assert.deepEqual(titles("zoe CAFE", "newest"), [CAFE.title]);
  assert.deepEqual(titles("author harbour", "newest"), [HARBOUR.title]);
  assert.deepEqual(titles("nobody", "newest"), []);
});

const chapter = (start_ms: number, length_ms: number) => ({
  length_ms,
  start_ms,
  title: "One",
});

test("a book says its authors, chapters and length, and leaves out what is not known", () => {
  const file = { bucket: "m", bytes: 1, content_type: "audio/mpeg", key: "k" };
  const added = "2026-01-01T12:00:00.000Z";
  const whole = book(ASIN, "Whole", added, {
    chapters: [chapter(0, 3_600_000), chapter(3_600_000, 1_800_000)],
  });
  assert.match(
    detailsOf(whole),
    /^Ada Author · 2 chapters · 1 h 30 min · Added /u
  );
  const parts = book(ASIN, "Parts", added, {
    files: [
      { ...file, duration_ms: 1_200_000 },
      { ...file, duration_ms: 1_200_000 },
      { ...file, duration_ms: 1_200_000 },
    ],
  });
  assert.match(detailsOf(parts), /3 chapters · 1 h · Added /u);
  assert.match(detailsOf(HARBOUR), /^Ada Author · 1 chapter · Added /u);
  assert.equal(
    detailsOf({ asin: ASIN, has_token: false, status: "copying", title: "T" }),
    ""
  );
});

/** A console whose worker keeps which feeds have an address, as the real one does. */
const page = (
  start: { readonly open?: string[]; readonly state?: string } = {}
) => {
  const open = new Set(start.open);
  const input = Schema.decodeUnknownSync(mintToken.input);
  let made = 0;
  const console = fakeConsole(
    (id, payload) => {
      if (id === listBooks.id) {
        return {
          books: [{ ...HARBOUR, has_token: open.has(ASIN) }],
          library_feed: `${PRIVATE}/audiobooks/feed`,
          library_has_token: open.has("library"),
          reach: "private_network",
        };
      }
      const feed = input(payload).asin ?? "library";
      if (id === revokeToken.id) {
        return { feed, revoked: open.delete(feed) };
      }
      assert.equal(id, mintToken.id);
      open.add(feed);
      made += 1;
      const address = `${PRIVATE}/${feed}`;
      const token = `t${made}`;
      return { address, feed, token, with_token: `${address}?key=${token}` };
    },
    { state: start.state ?? "connected" }
  );
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(books);
  registry.mount(makeAddress);
  registry.mount(closeAddress);
  const settled = { suspendOnWaiting: true } as const;
  return {
    asked: (id: string) =>
      console.calls.filter(({ functionId }) => functionId === id),
    close: async (feed: typeof FEED | typeof EVERY_BOOK) => {
      registry.set(closeAddress, feed);
      return await Effect.runPromise(
        AtomRegistry.getResult(registry, closeAddress, settled)
      );
    },
    console,
    listed: async () =>
      await Effect.runPromise(AtomRegistry.getResult(registry, books, settled)),
    make: async (feed: typeof FEED | typeof EVERY_BOOK, replace: boolean) => {
      registry.set(makeAddress, { feed, replace });
      return await Effect.runPromise(
        Effect.result(AtomRegistry.getResult(registry, makeAddress, settled))
      );
    },
    open,
  };
};

test("making an address gives the one with the key in it, and the list is read again", async () => {
  const at = page();
  const before = await at.listed();
  assert.equal(before.books[0]?.has_token, false);
  const made = await at.make(FEED, false);
  assert.ok(made._tag === "Success");
  assert.equal(made.success, `${PRIVATE}/${ASIN}?key=t1`);
  assert.deepEqual(at.asked(mintToken.id)[0]?.payload, { asin: ASIN });
  const after = await at.listed();
  assert.equal(after.books[0]?.has_token, true);
  // What it observes must never include the making of an address.
  assert.ok(
    at.console.observers.every(({ source }) => source !== mintToken.id)
  );
});

test("an address made elsewhere since the page looked is not replaced without asking", async () => {
  const at = page();
  await at.listed();
  at.open.add(ASIN);
  const refused = await at.make(FEED, false);
  assert.ok(refused._tag === "Failure");
  assert.equal(refused.failure._tag, "AlreadyHasAddress");
  assert.equal(at.asked(mintToken.id).length, 0);
  const replaced = await at.make(FEED, true);
  assert.equal(replaced._tag, "Success");
  assert.equal(at.asked(mintToken.id).length, 1);
});

test("the feed of every book has its own address, made and closed without a book's", async () => {
  const at = page({ open: [ASIN] });
  const made = await at.make(EVERY_BOOK, false);
  assert.ok(made._tag === "Success");
  assert.equal(made.success, `${PRIVATE}/library?key=t1`);
  assert.deepEqual(at.asked(mintToken.id)[0]?.payload, {});
  await at.close(EVERY_BOOK);
  assert.deepEqual(at.asked(revokeToken.id)[0]?.payload, {});
  assert.deepEqual([...at.open], [ASIN]);
  const listed = await at.listed();
  assert.equal(listed.library_has_token, false);
});

test("while the console is disconnected no address is made or replaced later", async () => {
  const at = page({ state: "reconnecting" });
  for (const replace of [false, true]) {
    // oxlint-disable-next-line no-await-in-loop -- one try after the other, as a person presses.
    const refused = await at.make(FEED, replace);
    assert.ok(refused._tag === "Failure");
    assert.equal(refused.failure._tag, "ConsoleNotConnected");
  }
  assert.equal(at.asked(mintToken.id).length, 0);
});
