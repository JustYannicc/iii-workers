// The console page: what the list tells it (which feeds have an address, and from where one opens,
// never a token), and its state (ui/src/state.ts) read as atoms over an in-memory console client.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { AtomRegistry } from "effect/reactivity";
import { call, serve, testLayer } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { configChangeId } from "iii-effect/client";
import { onTestFinished, test } from "vitest";

import { hashOf } from "../src/access.ts";
import { mintTokenLive, revokeTokenLive } from "../src/books.ts";
import { listBooks, mintToken, revokeToken } from "../src/contracts.ts";
import type { ListedEntry } from "../src/contracts.ts";
import { listBooksLive } from "../src/listed.ts";
import { settings } from "../src/settings.ts";
import { change, SCOPE } from "../src/store.ts";
import { arranged, detailsOf } from "../ui/src/books.ts";
import {
  books,
  closeAddress,
  EVERY_BOOK,
  given,
  makeAddress,
  problem,
  question,
  said,
} from "../ui/src/state.ts";
import type { Feed } from "../ui/src/state.ts";

const ASIN = "B0EXAMPLE1";
const FEED = { asin: ASIN, title: "The Quiet Harbour" };
const OTHER = { asin: "B0EXAMPLE2", title: "Café at Noon" };
const PRIVATE = "https://localhost:8443";

const book = (
  asin: string,
  title: string,
  added_at: string,
  more: Partial<ListedEntry> = {}
): ListedEntry => ({
  added_at,
  asin,
  authors: ["Ada Author"],
  chapters: 1,
  has_token: false,
  status: "ready",
  title,
  ...more,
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
          importBuckets: ["media"],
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
  const { afterAgain, answers, ids, minted } = await Effect.runPromise(
    Effect.gen(function* listing() {
      yield* change(ASIN, () => ({
        asin: ASIN,
        status: "ready",
        title: FEED.title,
      }));
      const before = yield* call(listBooks, {});
      const own = yield* call(mintToken, { asin: ASIN });
      const withOwn = yield* call(listBooks, {});
      const library = yield* call(mintToken, {});
      const withBoth = yield* call(listBooks, {});
      yield* call(revokeToken, { asin: ASIN });
      const after = yield* call(listBooks, {});
      const next = yield* call(mintToken, { asin: ASIN });
      const withNext = yield* call(listBooks, {});
      return {
        afterAgain: [next.token_id, withNext.books[0]?.token_id],
        answers: [before, withOwn, withBoth, after],
        ids: [own.token_id, library.token_id],
        minted: [own.token, library.token],
      };
    }).pipe(Effect.provide(worker(PRIVATE)))
  );
  assert.deepEqual(
    answers.map((answer) => [
      answer.books[0]?.has_token,
      answer.library_token.has_token,
    ]),
    [
      [false, false],
      [true, false],
      [true, true],
      [false, true],
    ]
  );
  // Which token, by an id: the one its minting answered with, and another for the next.
  assert.deepEqual(
    [answers[2]?.books[0]?.token_id, answers[2]?.library_token.token_id],
    ids
  );
  assert.equal(answers[3]?.books[0]?.token_id, undefined);
  assert.equal(afterAgain[0], afterAgain[1]);
  assert.notEqual(afterAgain[0], ids[0]);
  const spoken = JSON.stringify(answers);
  for (const token of minted) {
    assert.ok(!spoken.includes(token));
    assert.ok(!spoken.includes(hashOf(token)));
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

test("a book taken out comes last, whether or not what it was is kept with it", () => {
  const out: ListedEntry = { ...CAFE, status: "skipped" };
  const [first, last] = arranged([out, HARBOUR], "", "newest");
  assert.deepEqual([first?.title, last?.title], [HARBOUR.title, CAFE.title]);
});

test("a book says its authors, chapters and length, and leaves out what is not known", () => {
  const long = book(ASIN, "Long", "2026-01-01T12:00:00.000Z", {
    chapters: 2,
    length_ms: 5_400_000,
  });
  assert.match(
    detailsOf(long),
    /^Ada Author · 2 chapters · 1 h 30 min · Added /u
  );
  assert.match(detailsOf(HARBOUR), /^Ada Author · 1 chapter · Added /u);
  assert.equal(
    detailsOf(book(ASIN, "Undated", "2026-13-01T00:00:00Z")),
    "Ada Author · 1 chapter"
  );
  assert.equal(
    detailsOf({ asin: ASIN, has_token: false, status: "copying", title: "T" }),
    ""
  );
});

/** A console whose worker keeps each feed's token, as the real one does. */
const page = (
  start: {
    /** The private address set while the page reads the books after the first ones. */
    readonly movesTo?: string;
    readonly open?: string[];
    readonly size?: number;
    readonly state?: string;
  } = {}
) => {
  const open = new Map((start.open ?? []).map((feed) => [feed, "t0"]));
  const input = Schema.decodeUnknownSync(mintToken.input);
  const asked = Schema.decodeUnknownSync(listBooks.input);
  let made = 0;
  let answers = true;
  let lists = true;
  let host = PRIVATE;
  const placeOf = (feed: string) =>
    feed === "library"
      ? `${host}/audiobooks/feed`
      : `${host}/audiobooks/books/${feed}/feed`;
  const tokenOf = (feed: string) => {
    const token_id = open.get(feed);
    return token_id === undefined
      ? { has_token: false }
      : { has_token: true, token_id };
  };
  const console = fakeConsole(
    (id, payload) => {
      if (id === listBooks.id) {
        if (!lists) {
          throw new Error("the list was not read");
        }
        const { cursor = "" } = asked(payload);
        if (cursor !== "" && start.movesTo !== undefined) {
          host = start.movesTo;
        }
        const left = [HARBOUR, CAFE].filter(({ asin }) => asin > cursor);
        const some = left.slice(0, start.size ?? 100);
        return {
          books: some.map((each) => ({
            ...each,
            feed: placeOf(each.asin),
            ...tokenOf(each.asin),
          })),
          library_feed: placeOf("library"),
          library_token: tokenOf("library"),
          next_cursor:
            some.length < left.length ? (some.at(-1)?.asin ?? null) : null,
          reach: host === PRIVATE ? "private_network" : "nowhere",
          total: 2,
        };
      }
      const { asin: feed = "library", replace } = input(payload);
      if (id === revokeToken.id) {
        const revoked = open.delete(feed);
        if (!answers) {
          throw new Error("the answer was lost");
        }
        return { feed, revoked };
      }
      assert.equal(id, mintToken.id);
      if (open.has(feed) && replace !== true) {
        throw typedFailure(mintToken.id, { _tag: "FeedHasToken", feed });
      }
      made += 1;
      const token = `t${made}`;
      open.set(feed, token);
      if (!answers) {
        throw new Error("the answer was lost");
      }
      const address = placeOf(feed);
      return {
        address,
        feed,
        token,
        token_id: token,
        with_token: `${address}?key=${token}`,
      };
    },
    { state: start.state ?? "connected" }
  );
  const registry = console.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(books);
  registry.mount(given);
  registry.mount(makeAddress);
  registry.mount(closeAddress);
  const settled = { suspendOnWaiting: true } as const;
  const listed = async () =>
    await Effect.runPromise(AtomRegistry.getResult(registry, books, settled));
  return {
    asked: (id: string) =>
      console.calls.filter(({ functionId }) => functionId === id),
    close: async (feed: Feed) => {
      registry.set(closeAddress, feed);
      return await Effect.runPromise(
        Effect.result(AtomRegistry.getResult(registry, closeAddress, settled))
      );
    },
    console,
    listed,
    loseAnswers: () => {
      answers = false;
    },
    loseLists: () => {
      lists = false;
    },
    make: async (feed: Feed, replace: boolean) => {
      registry.set(makeAddress, { feed, replace });
      return await Effect.runPromise(
        Effect.result(AtomRegistry.getResult(registry, makeAddress, settled))
      );
    },
    move: async (to: string) => {
      host = to;
      await console.fire(configChangeId("audiobook-feed"));
    },
    open,
    registry,
    /** The addresses the page shows, by feed, once it has read the books again. */
    shown: async () => {
      await listed();
      return Object.fromEntries(
        [...registry.get(given)].map(([feed, { address }]) => [feed, address])
      );
    },
  };
};

test("the page reads on until it has every book, when the list answers only some at a time", async () => {
  const at = page({ open: [OTHER.asin], size: 1 });
  const all = await at.listed();
  assert.deepEqual(
    all.books.map(({ asin, has_token }) => [asin, has_token]),
    [
      [ASIN, false],
      [OTHER.asin, true],
    ]
  );
  assert.deepEqual(
    at.asked(listBooks.id).map(({ payload }) => payload),
    [{ limit: 100 }, { cursor: ASIN, limit: 100 }]
  );
});

test("the page starts over when the private address becomes a public one while it reads, so it knows that nothing opens", async () => {
  const elsewhere = "https://books.example.com";
  const at = page({ movesTo: elsewhere, size: 1 });
  const all = await at.listed();
  assert.deepEqual(
    [all.library_feed, ...all.books.map(({ feed }) => feed)],
    [
      `${elsewhere}/audiobooks/feed`,
      `${elsewhere}/audiobooks/books/${ASIN}/feed`,
      `${elsewhere}/audiobooks/books/${OTHER.asin}/feed`,
    ]
  );
  assert.equal(all.reach, "nowhere");
  assert.equal(at.asked(listBooks.id).length, 4);
});

test("an address made for one book stays while another's is made, and each is the one with its key", async () => {
  const at = page();
  await at.listed();
  const made = await at.make(FEED, false);
  assert.ok(made._tag === "Success");
  assert.equal(made.success, `${PRIVATE}/audiobooks/books/${ASIN}/feed?key=t1`);
  assert.deepEqual(at.asked(mintToken.id)[0]?.payload, {
    asin: ASIN,
    replace: false,
  });
  await at.make(OTHER, false);
  await at.make(EVERY_BOOK, false);
  assert.deepEqual(await at.shown(), {
    [ASIN]: `${PRIVATE}/audiobooks/books/${ASIN}/feed?key=t1`,
    [OTHER.asin]: `${PRIVATE}/audiobooks/books/${OTHER.asin}/feed?key=t2`,
    library: `${PRIVATE}/audiobooks/feed?key=t3`,
  });
  const after = await at.listed();
  assert.equal(after.books[0]?.has_token, true);
  // What it observes must never include the making of an address.
  assert.ok(
    at.console.observers.every(({ source }) => source !== mintToken.id)
  );
  await at.close(FEED);
  assert.deepEqual(Object.keys(await at.shown()), [OTHER.asin, "library"]);
});

test("an address made elsewhere since the page looked is not replaced without asking", async () => {
  const at = page();
  await at.listed();
  at.open.set(ASIN, "elsewhere");
  const refused = await at.make(FEED, false);
  assert.ok(refused._tag === "Failure");
  assert.equal(refused.failure._tag, "FeedHasToken");
  assert.equal(at.open.get(ASIN), "elsewhere");
  const listed = await at.listed();
  assert.equal(listed.books[0]?.has_token, true);
  const replaced = await at.make(FEED, true);
  assert.equal(replaced._tag, "Success");
  assert.equal(at.open.get(ASIN), "t1");
});

test("the feed of every book has its own address, made and closed without a book's", async () => {
  const at = page({ open: [ASIN] });
  const made = await at.make(EVERY_BOOK, false);
  assert.ok(made._tag === "Success");
  assert.equal(made.success, `${PRIVATE}/audiobooks/feed?key=t1`);
  assert.deepEqual(at.asked(mintToken.id)[0]?.payload, { replace: false });
  await at.close(EVERY_BOOK);
  assert.deepEqual(at.asked(revokeToken.id)[0]?.payload, {});
  assert.deepEqual([...at.open.keys()], [ASIN]);
  const listed = await at.listed();
  assert.equal(listed.library_token.has_token, false);
});

test("an address closed or replaced elsewhere goes from the page, and no other does", async () => {
  const at = page();
  await at.listed();
  await at.make(FEED, false);
  await at.make(OTHER, false);
  at.open.delete(ASIN);
  await at.console.fire(revokeToken.id);
  assert.deepEqual(Object.keys(await at.shown()), [OTHER.asin]);
  // Making one tells nobody; the page finds out with whatever it reads next.
  at.open.set(OTHER.asin, "elsewhere");
  await at.close(FEED);
  assert.deepEqual(await at.shown(), {});
});

test("an address whose replacing was not answered goes from the page: it may be ended", async () => {
  const at = page();
  await at.listed();
  await at.make(FEED, false);
  await at.make(OTHER, false);
  at.loseAnswers();
  const lost = await at.make(FEED, true);
  assert.ok(lost._tag === "Failure");
  assert.equal(lost.failure._tag, "CallFailed");
  assert.deepEqual(Object.keys(await at.shown()), [OTHER.asin]);
});

test("an unanswered first try leaves an address shown: only a replacing can have ended it", async () => {
  const at = page();
  await at.listed();
  await at.make(FEED, false);
  at.loseLists();
  at.open.delete(ASIN);
  at.loseAnswers();
  const lost = await at.make(FEED, false);
  assert.ok(lost._tag === "Failure");
  assert.equal(lost.failure._tag, "CallFailed");
  assert.deepEqual([...at.registry.get(given).keys()], [ASIN]);
});

test("a changed private address moves the addresses shown, each with its own key", async () => {
  const at = page();
  await at.listed();
  await at.make(FEED, false);
  await at.make(EVERY_BOOK, false);
  await at.move("https://localhost:9443");
  assert.deepEqual(await at.shown(), {
    [ASIN]: `https://localhost:9443/audiobooks/books/${ASIN}/feed?key=t1`,
    library: "https://localhost:9443/audiobooks/feed?key=t2",
  });
  assert.equal(at.registry.get(given).get(ASIN)?.copy, "moved");
});

test("a close that worked without an answer takes its message and question back, and is said", async () => {
  const at = page();
  await at.listed();
  await at.make(FEED, false);
  at.loseAnswers();
  await at.close(FEED);
  at.registry.set(problem, { about: "close", feed: FEED, text: "may work" });
  at.registry.set(question, { about: "close", feed: FEED });
  await at.console.fire(revokeToken.id);
  await at.listed();
  assert.equal(at.registry.get(problem), undefined);
  assert.equal(at.registry.get(question), undefined);
  assert.equal(at.registry.get(said)?.text, `Address of ${FEED.title} closed.`);
});

test("while the console is disconnected nothing is sent, and the address shown stays", async () => {
  const at = page();
  await at.listed();
  await at.make(FEED, false);
  at.console.connection("reconnecting");
  const refused = [
    await at.make(OTHER, false),
    await at.make(FEED, true),
    await at.close(FEED),
  ];
  assert.deepEqual(
    refused.map((each) => each._tag === "Failure" && each.failure._tag),
    ["ConsoleNotConnected", "ConsoleNotConnected", "ConsoleNotConnected"]
  );
  assert.equal(at.asked(mintToken.id).length, 1);
  assert.equal(at.asked(revokeToken.id).length, 0);
  assert.deepEqual(Object.keys(await at.shown()), [ASIN]);
});
