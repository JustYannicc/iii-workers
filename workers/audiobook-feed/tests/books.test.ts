// The feed's functions on a test worker: the audible worker and iii's storage stand in, iii's state
// is the test layer's own. What a book's record goes through: copying, ready, failed, taken out.
import assert from "node:assert/strict";

import {
  downloadBook,
  DownloadFailed,
  listLibrary,
  ServiceRefused,
} from "audible/contracts";
import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { test } from "vitest";

import {
  addBookLive,
  NEW_BOOKS_OBSERVER,
  importBookLive,
  listBooksLive,
  onNewBookLive,
  removeBookLive,
  syncLive,
} from "../src/books.ts";
import {
  addBook,
  CopyFailed,
  importBook,
  listBooks,
  MissingFile,
  onNewBook,
  removeBook,
  sync,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { deleteObject, headObject } from "../src/storage.ts";
import { SCOPE } from "../src/store.ts";

const defaults = {
  account: "",
  checkEveryMinutes: 60,
  copy: "new" as "new" | "all" | "none",
  parallelCopies: 2,
  privateAddress: "https://localhost:8443",
  title: "Audiobooks",
  waitSeconds: 20,
};

const copyOf = (asin: string) => ({
  asin,
  authors: ["Ada Author"],
  bytes: 1000,
  chapters: [{ length_ms: 1000, start_ms: 0, title: "One" }],
  content_type: "audio/mp4",
  cover: { bucket: "media", key: `audible/${asin}/cover.jpg` },
  file: { bucket: "media", key: `audible/${asin}/book.m4b` },
  narrators: ["Ned"],
  runtime_ms: 1000,
  status: "done" as const,
  title: `Book ${asin}`,
});

interface World {
  /** Calls to download per ASIN; a book answers working until its count reaches `readyAfter`. */
  readonly downloads: Map<string, number>;
  readonly readyAfter: number;
  readonly failing: Set<string>;
  /** Books whose copy Audible refuses outright, not as a DownloadFailed. */
  readonly refusing: Set<string>;
  /** Books the audible worker breaks on, so the call itself fails. */
  readonly breaking: Set<string>;
  readonly library: string[];
  /** A library book's marketplace, us unless named here. */
  readonly owned: Map<string, "de" | "us">;
  /** The marketplace each download asked, in order, per ASIN. */
  readonly asked: Map<string, (string | undefined)[]>;
  readonly stored: Set<string>;
  readonly deleted: string[];
}

const world = (extra: Partial<World> = {}): World => ({
  asked: new Map(),
  breaking: new Set(),
  deleted: [],
  downloads: new Map(),
  failing: new Set(),
  refusing: new Set(),
  library: [],
  owned: new Map(),
  readyAfter: 1,
  stored: new Set(),
  ...extra,
});

const worker = (state: World, options: Partial<typeof defaults> = {}) => {
  const standIns = serve(
    implement(downloadBook, ({ asin, marketplace }) => {
      state.asked.set(asin, [...(state.asked.get(asin) ?? []), marketplace]);
      const count = (state.downloads.get(asin) ?? 0) + 1;
      state.downloads.set(asin, count);
      if (state.breaking.has(asin)) {
        return Effect.die(new Error("the audible worker broke"));
      }
      if (state.refusing.has(asin)) {
        return Effect.fail(
          new ServiceRefused({
            reason:
              "Forbidden: this account is blocked, see https://help.example.com/blocked?id=7",
            service: "Audible",
            status: 403,
          })
        );
      }
      if (state.failing.has(asin)) {
        return Effect.fail(
          // Words a worker should never pass on, as if one did: an address and Audible's sentence.
          new DownloadFailed({
            asin,
            denied: ["CustomerThrottled"],
            message:
              "Your request was throttled, see https://help.example.com/throttle?sig=SECRET for more.",
            reason: "not_licensed",
          })
        );
      }
      return Effect.succeed(
        count >= state.readyAfter
          ? copyOf(asin)
          : {
              asin,
              elapsed_seconds: 3,
              stage: "download" as const,
              status: "working" as const,
            }
      );
    }),
    implement(listLibrary, ({ page }) =>
      Effect.succeed({
        items:
          (page ?? 1) === 1
            ? state.library.map((asin) => ({
                asin,
                authors: [],
                finished: false,
                kind: "owned" as const,
                marketplace: state.owned.get(asin) ?? ("us" as const),
                narrators: [],
                series: [],
                title: `Book ${asin}`,
              }))
            : [],
      })
    ),
    implement(headObject, ({ bucket, key }) =>
      state.stored.has(`${bucket}/${key}`)
        ? Effect.succeed({ content_type: "audio/mpeg", size: 4242 })
        : Effect.die(new Error("OBJECT_NOT_FOUND"))
    ),
    implement(deleteObject, ({ bucket, key }) =>
      Effect.sync(() => {
        state.deleted.push(`${bucket}/${key}`);
        return { deleted: true };
      })
    )
  );
  const functions = serve(
    listBooksLive,
    addBookLive,
    removeBookLive,
    importBookLive,
    syncLive,
    onNewBookLive
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({ ...defaults, ...options }),
        keyValueStore({ scope: SCOPE })
      )
    )
  );
  const layer = Layer.mergeAll(functions, standIns).pipe(
    Layer.provideMerge(testLayer())
  );
  return async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(layer)));
};

test("adding a book records it copying, then ready with its own feed address", async () => {
  const state = world({ readyAfter: 2 });
  const run = worker(state);
  const result = await run(
    Effect.gen(function* adding() {
      const first = yield* call(addBook, {
        asin: "B000000001",
        wait_seconds: 0,
      });
      const second = yield* call(addBook, { asin: "B000000001" });
      const listed = yield* call(listBooks, {});
      return { first, listed, second };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(result.success.first.status, "copying");
  assert.equal(result.success.second.status, "ready");
  assert.equal(
    result.success.second.feed,
    "https://localhost:8443/audiobooks/books/B000000001/feed"
  );
  assert.deepEqual(result.success.second.book?.files, [
    {
      bucket: "media",
      bytes: 1000,
      content_type: "audio/mp4",
      duration_ms: 1000,
      key: "audible/B000000001/book.m4b",
    },
  ]);
  assert.equal(
    result.success.listed.library_feed,
    "https://localhost:8443/audiobooks/feed"
  );
  assert.equal(result.success.listed.books.length, 1);
});

test("a copy Audible refuses is recorded failed with the feed's own sentence, never the failure's words or address", async () => {
  const state = world({ failing: new Set(["B000000002"]) });
  const run = worker(state);
  const result = await run(
    Effect.gen(function* adding() {
      const failed = yield* Effect.result(
        call(addBook, { asin: "B000000002" })
      );
      const listed = yield* call(listBooks, {});
      return { failed, listed };
    })
  );
  assert.ok(result._tag === "Success");
  assert.ok(
    result.success.failed._tag === "Failure" &&
      result.success.failed.failure instanceof CopyFailed
  );
  assert.equal(result.success.listed.books[0]?.status, "failed");
  assert.equal(
    result.success.listed.books[0]?.reason,
    "Audible did not grant a download of this book (CustomerThrottled)"
  );
  assert.ok(
    result.success.failed._tag === "Failure" &&
      result.success.failed.failure instanceof CopyFailed
  );
  assert.doesNotMatch(
    JSON.stringify([
      result.success.listed.books,
      result.success.failed.failure,
    ]),
    /was throttled|https|help\.example|SECRET/u
  );
});

test("files already in storage come into the feeds without Audible; missing ones are refused", async () => {
  const state = world({
    stored: new Set([
      "media/imported/B0EXAMPLE2/000.mp3",
      "media/imported/B0EXAMPLE2/001.mp3",
    ]),
  });
  const run = worker(state);
  const good = await run(
    call(importBook, {
      asin: "B0EXAMPLE2",
      files: [
        {
          bucket: "media",
          key: "imported/B0EXAMPLE2/000.mp3",
          title: "Part One",
        },
        { bucket: "media", key: "imported/B0EXAMPLE2/001.mp3" },
      ],
      title: "Tidewater",
    })
  );
  assert.ok(good._tag === "Success");
  assert.equal(good.success.status, "ready");
  assert.deepEqual(
    good.success.book?.files.map((file) => [
      file.bytes,
      file.content_type,
      file.title ?? null,
    ]),
    [
      [4242, "audio/mpeg", "Part One"],
      [4242, "audio/mpeg", null],
    ]
  );
  assert.equal(state.downloads.size, 0);

  const bad = await run(
    call(importBook, {
      asin: "B0EXAMPLE2",
      files: [{ bucket: "media", key: "imported/nothing.mp3" }],
      title: "Tidewater",
    })
  );
  assert.ok(bad._tag === "Failure" && bad.failure instanceof MissingFile);
});

test("a book taken out stays out of the sync, and its files go only when asked", async () => {
  const state = world({ library: ["B000000003"] });
  const run = worker(state, { copy: "all" });
  const result = await run(
    Effect.gen(function* removing() {
      yield* call(addBook, { asin: "B000000003" });
      const removed = yield* call(removeBook, {
        asin: "B000000003",
        delete_files: true,
      });
      const synced = yield* call(sync, {});
      return { removed, synced };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(result.success.removed.status, "skipped");
  assert.equal(result.success.removed.book, undefined);
  assert.deepEqual(state.deleted, [
    "media/audible/B000000003/book.m4b",
    "media/audible/B000000003/cover.jpg",
  ]);
  assert.deepEqual(result.success.synced.started, []);
  assert.equal(state.downloads.get("B000000003"), 1, "not copied again");
});

test("with copy all, a sync starts at most parallelCopies books and the rest wait", async () => {
  const state = world({
    library: ["B000000011", "B000000012", "B000000013"],
    readyAfter: 99,
  });
  const run = worker(state, { copy: "all", parallelCopies: 2 });
  const result = await run(
    Effect.gen(function* syncing() {
      const first = yield* call(sync, {});
      const second = yield* call(sync, {});
      return { first, second };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(result.success.first.started, ["B000000011", "B000000012"]);
  // Both still copying: the second sync looks at them and starts nothing new.
  assert.deepEqual(result.success.second.started, ["B000000011", "B000000012"]);
  assert.equal(state.downloads.has("B000000013"), false);
});

/** A call as the engine delivers audible::on-purchase to the feed's own observer. */
const delivered = { metadata: { __test_observer: NEW_BOOKS_OBSERVER } };

const purchase = (asin: string, kind: "owned" | "plus") => ({
  input: {
    account: "us",
    asin,
    authors: [],
    kind,
    marketplace: "us" as const,
    title: `Book ${asin}`,
  },
});

test("a new book from Audible is copied at once, unless it is a Plus loan or copying is off", async () => {
  const state = world();
  const on = worker(state);
  const result = await on(
    Effect.gen(function* observing() {
      const owned = yield* call(
        onNewBook,
        purchase("B000000021", "owned"),
        delivered
      );
      const plus = yield* call(
        onNewBook,
        purchase("B000000022", "plus"),
        delivered
      );
      return { owned, plus };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    owned: { started: true },
    plus: { started: false },
  });

  const off = worker(world(), { copy: "none" });
  const none = await off(
    call(onNewBook, purchase("B000000023", "owned"), delivered)
  );
  assert.ok(none._tag === "Success" && !none.success.started);
});

test("a book owned in another marketplace is copied from that marketplace, by the sync and by its event", async () => {
  const state = world({
    library: ["B000000031"],
    owned: new Map([["B000000031", "de"]]),
    readyAfter: 99,
  });
  const run = worker(state, { copy: "all", parallelCopies: 2 });
  const result = await run(
    Effect.gen(function* copying() {
      yield* call(sync, {});
      // Still copying: the next sync looks again, from the marketplace kept with the book.
      yield* call(sync, {});
      yield* call(
        onNewBook,
        {
          input: {
            ...purchase("B000000032", "owned").input,
            marketplace: "de" as const,
          },
        },
        delivered
      );
      return yield* call(listBooks, {});
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(state.asked.get("B000000031"), ["de", "de"]);
  assert.deepEqual(state.asked.get("B000000032"), ["de"]);
  assert.deepEqual(
    result.success.books.map(({ asin, marketplace }) => ({
      asin,
      marketplace,
    })),
    [
      { asin: "B000000031", marketplace: "de" },
      { asin: "B000000032", marketplace: "de" },
    ]
  );
});

test("any refusal from the audible worker marks the book failed with the feed's sentence and its status only, freeing its place", async () => {
  const state = world({ refusing: new Set(["B000000031"]) });
  const run = worker(state);
  const result = await run(
    Effect.gen(function* observing() {
      yield* call(onNewBook, purchase("B000000031", "owned"), delivered);
      return yield* call(listBooks, {});
    })
  );
  assert.ok(result._tag === "Success");
  const [book] = result.success.books;
  assert.equal(book?.status, "failed");
  assert.equal(book?.reason, "Audible refused the request (HTTP 403)");
});

test("a purchase event for a book already in the feeds leaves it as it is", async () => {
  const state = world();
  const run = worker(state);
  const result = await run(
    Effect.gen(function* observing() {
      yield* call(addBook, { asin: "B000000041" });
      const again = yield* call(
        onNewBook,
        purchase("B000000041", "owned"),
        delivered
      );
      const listed = yield* call(listBooks, {});
      return { again, listed };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.again, { started: false });
  assert.equal(result.success.listed.books[0]?.status, "ready");
  assert.equal(state.downloads.get("B000000041"), 1);
});

test("a sync whose audible worker does not answer records the book failed with why, never leaving it copying", async () => {
  const state = world({
    breaking: new Set(["B000000041"]),
    library: ["B000000041"],
  });
  const run = worker(state, { copy: "all" });
  const result = await run(
    Effect.gen(function* syncing() {
      const synced = yield* call(sync, {});
      const { books } = yield* call(listBooks, {});
      return { books, synced };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(result.success.synced.started, ["B000000041"]);
  const [book] = result.success.books;
  assert.equal(book?.status, "failed");
  assert.equal(book?.reason, "the audible worker did not answer");
});

test("a direct call of on-new-book, or one for another observer, copies nothing", async () => {
  const state = world();
  const run = worker(state);
  const result = await run(
    Effect.gen(function* calling() {
      const direct = yield* call(onNewBook, purchase("B000000061", "owned"));
      const other = yield* call(onNewBook, purchase("B000000062", "owned"), {
        metadata: { __test_observer: "someone-elses-observer" },
      });
      const { books } = yield* call(listBooks, {});
      return { books, direct, other };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.direct, { started: false });
  assert.deepEqual(result.success.other, { started: false });
  assert.deepEqual(result.success.books, []);
  assert.equal(state.downloads.size, 0);
});
