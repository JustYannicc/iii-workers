// The feed's functions on a test worker: the audible worker and iii's storage stand in, iii's state
// is the test layer's own. What a book's record goes through: copying, ready, failed, taken out.
import assert from "node:assert/strict";

import {
  downloadBook,
  DownloadFailed,
  listLibrary,
  ServiceRefused,
} from "audible/contracts";
import { getAccount } from "connect/contracts";
import { Effect, Layer, Option, Schema } from "effect";
import { call, implement, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";
import { headObject } from "iii-effect-adapters/storage";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import {
  addBookLive,
  NEW_BOOKS_OBSERVER,
  importBookLive,
  listBooksLive,
  onNewBookLive,
  removeBookLive,
} from "../src/books.ts";
import {
  addBook,
  AlreadyInFeed,
  CopyFailed,
  importBook,
  listBooks,
  mintToken,
  MissingFile,
  onNewBook,
  OtherBucket,
  removeBook,
  revokeToken,
  StorageSilent,
  sync,
  WrongFile,
} from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import { change, SCOPE } from "../src/store.ts";
import { syncLive } from "../src/sync.ts";

const defaults = {
  account: "",
  checkEveryMinutes: 60,
  copy: "new" as "new" | "all" | "none",
  importBuckets: ["media"],
  parallelCopies: 2,
  privateAddress: "https://localhost:8443",
  title: "Audiobooks",
  waitSeconds: 20,
};

/** The type storage has for a file, by its name. */
const TYPES: readonly (readonly [string, string])[] = [
  [".mp3", "audio/mpeg"],
  [".jpg", "image/jpeg"],
  [".zip", "application/zip"],
];
const typeOf = (key: string) =>
  TYPES.find(([end]) => key.endsWith(end))?.[1] ?? "application/octet-stream";

const copyOf = (asin: string, account: string, accountId: string) => ({
  account,
  account_id: accountId,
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
  readyAfter: number;
  /**
   * When what `worker` was given runs, once: while a copy is made, or one of the others is asked.
   * `record`: right after a book's record was read, once connect was asked whose copy it is.
   */
  during: "connect" | "copy" | "library" | "record" | "storage" | null;
  /** Whether storage answers nothing. */
  silent: boolean;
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
  /** The account each download asked for by name, in order, per ASIN. */
  readonly askedFor: Map<string, (string | undefined)[]>;
  readonly stored: Set<string>;
  readonly deleted: string[];
  /** Connect's id of each account by its name now; the default account is `work`. */
  readonly ids: Map<string, string>;
  /** Accounts by the name Connections shows, with the stored one connect answers. */
  readonly titles: Map<string, string>;
}

const WORK_ID = "0d7a1f3e-5b2c-4e8a-9f61-3c4b2a1d0e9f";

const HOME = { account: "home", id: "7b1e0c52-9d3a-4f6b-8a47-5e2c9f1b0d63" };
const withHome = () =>
  new Map([
    ["work", WORK_ID],
    [HOME.account, HOME.id],
  ]);

const world = (extra: Partial<World> = {}): World => ({
  asked: new Map(),
  askedFor: new Map(),
  breaking: new Set(),
  deleted: [],
  downloads: new Map(),
  during: null,
  silent: false,
  failing: new Set(),
  ids: new Map([["work", WORK_ID]]),
  refusing: new Set(),
  library: [],
  owned: new Map(),
  readyAfter: 1,
  stored: new Set(),
  titles: new Map(),
  ...extra,
});

/** There is no worker to run a step in yet. */
const beforeItRuns = (
  _step: Effect.Effect<unknown, never, IIIWorker>
): Effect.Effect<unknown> => Effect.void;

const worker = (
  state: World,
  options: Partial<typeof defaults> = {},
  meanwhile: Effect.Effect<unknown, never, IIIWorker> = Effect.void
) => {
  let isAsked = false;
  /** Runs what a test does meanwhile as the worker under test. */
  let inWorker = beforeItRuns;
  const at = (when: World["during"]) =>
    Effect.suspend(() => {
      if (state.during !== when) {
        return Effect.void;
      }
      state.during = null;
      return meanwhile;
    });
  const standIns = serve(
    implement(getAccount, ({ account: named = "work", service }) => {
      const account = state.titles.get(named) ?? named;
      const found = {
        account,
        connected_at: "2026-01-01T00:00:00.000Z",
        default: account === "work",
        identity: { id: "1", name: "someone@example.com" },
        labels: [],
        scopes: [],
        service,
        services: [service],
        sign_in_url: `http://127.0.0.1:3111/connect/start?service=${service}`,
        status: "connected" as const,
      };
      const id = state.ids.get(account);
      // A connect from before ids answers none.
      return Effect.as(
        at("connect"),
        id === undefined ? found : { ...found, account_id: id }
      );
    }),
    implement(downloadBook, ({ account, asin, marketplace }) => {
      state.asked.set(asin, [...(state.asked.get(asin) ?? []), marketplace]);
      state.askedFor.set(asin, [...(state.askedFor.get(asin) ?? []), account]);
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
      return Effect.as(
        at("copy"),
        count >= state.readyAfter
          ? copyOf(
              asin,
              account ?? "work",
              state.ids.get(account ?? "work") ?? "no-id"
            )
          : {
              asin,
              elapsed_seconds: 3,
              stage: "download" as const,
              status: "working" as const,
            }
      );
    }),
    implement(listLibrary, ({ page }) =>
      Effect.as(at("library"), {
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
      Effect.andThen(
        at("storage"),
        Effect.suspend(() => {
          if (state.silent) {
            return Effect.die(new Error("the storage worker broke"));
          }
          // As iii's storage worker says it, behind the prefix its SDK puts there.
          return state.stored.has(`${bucket}/${key}`)
            ? Effect.succeed({
                content_type: typeOf(key),
                etag: "e1",
                last_modified: "2026-12-01T00:00:00Z",
                size: 4242,
              })
            : Effect.die(
                new Error(
                  `handler error: ${JSON.stringify({ bucket, code: "OBJECT_NOT_FOUND", key })}`
                )
              );
        })
      )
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
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId, payload }, proceed) => {
          isAsked ||= functionId === getAccount.id;
          const isRecord =
            functionId === stateGet.id &&
            JSON.stringify(payload).includes("book/");
          return isAsked && isRecord
            ? Effect.tap(proceed, () => inWorker(at("record")))
            : proceed;
        },
      })
    )
  );
  return async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(
      Effect.gen(function* running() {
        const context = yield* Effect.context<IIIWorker>();
        inWorker = Effect.provide(context);
        return yield* Effect.result(effect);
      }).pipe(Effect.provide(layer))
    );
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
      asin: "B0EXAMPLE3",
      files: [{ bucket: "media", key: "imported/nothing.mp3" }],
      title: "Tidewater",
    })
  );
  assert.ok(bad._tag === "Failure" && bad.failure instanceof MissingFile);
});

test("a book brought over keeps the date it had, imported again too, and a date that is none is refused", async () => {
  const run = worker(
    world({ stored: new Set(["media/imported/B0EXAMPLE2/000.mp3"]) })
  );
  const book = {
    asin: "B0EXAMPLE2",
    files: [{ bucket: "media", key: "imported/B0EXAMPLE2/000.mp3" }] as const,
    title: "Tidewater",
  };
  const added_at = "2025-12-21T00:00:00Z";
  const first = await run(call(importBook, { ...book, added_at }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.book?.added_at, added_at);

  const undated = await run(
    call(importBook, { ...book, added_at: "21 December" })
  );
  assert.equal(undated._tag, "Failure");

  // Brought over a second time, once it was taken out: without a date it keeps the one it had.
  const again = await run(
    Effect.gen(function* twice() {
      yield* call(importBook, { ...book, added_at });
      yield* call(removeBook, { asin: book.asin });
      const kept = yield* call(importBook, book);
      yield* call(removeBook, { asin: book.asin });
      const other = yield* call(importBook, {
        ...book,
        added_at: "2024-02-29T08:30:00Z",
      });
      const before = new Date().toISOString();
      const fresh = yield* call(importBook, { ...book, asin: "B0EXAMPLE4" });
      return { before, fresh, kept, other };
    })
  );
  assert.ok(again._tag === "Success", JSON.stringify(again));
  const { before, fresh, kept, other } = again.success;
  assert.equal(kept.book?.added_at, added_at);
  assert.equal(other.book?.added_at, "2024-02-29T08:30:00Z");
  assert.ok((fresh.book?.added_at ?? "") >= before, "a new one is of now");
});

test("a book in the feeds is not imported over, and only audio with an image cover comes in", async () => {
  const state = world({
    stored: new Set([
      "media/a.mp3",
      "media/book.m4b",
      "media/cover.jpg",
      "media/export.zip",
      "voices/note.mp3",
    ]),
  });
  const run = worker(state);
  const book = {
    asin: "B0EXAMPLE2",
    authors: ["Ada Author"],
    cover: { bucket: "media", key: "cover.jpg" },
    files: [{ bucket: "media", key: "a.mp3" }] as const,
    title: "Tidewater",
  };
  const result = await run(
    Effect.gen(function* importing() {
      yield* call(importBook, book);
      const again = yield* Effect.flip(
        call(importBook, { ...book, authors: [], title: "Other" })
      );
      const removed = yield* call(removeBook, { asin: book.asin });
      const back = yield* call(importBook, book);
      const wrong = yield* Effect.all(
        [
          { files: [{ bucket: "media", key: "export.zip" }] as const },
          { cover: { bucket: "media", key: "a.mp3" } },
        ].map((other) =>
          Effect.flip(
            call(importBook, { ...book, asin: "B0EXAMPLE4", ...other })
          )
        )
      );
      const plain = yield* call(importBook, {
        asin: "B0EXAMPLE5",
        files: [{ bucket: "media", key: "book.m4b" }],
        title: "No type in storage",
      });
      return { again, back, plain, removed, wrong };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { again, back, plain, removed, wrong } = result.success;
  assert.ok(again instanceof AlreadyInFeed);
  assert.deepEqual(removed.book?.authors, ["Ada Author"]);
  assert.equal(back.status, "ready");
  assert.equal(plain.status, "ready");
  assert.deepEqual(
    wrong.map((failure) => failure instanceof WrongFile && failure.wanted),
    ["audio", "image"]
  );
});

test("only buckets the setting names are imported from, and nothing is said of what another holds", async () => {
  const state = world({
    stored: new Set(["media/a.mp3", "voices/note.mp3", "voices/face.jpg"]),
  });
  const book = {
    asin: "B0EXAMPLE2",
    files: [{ bucket: "media", key: "a.mp3" }] as const,
    title: "Tidewater",
  };
  const imports = [
    { files: [{ bucket: "voices", key: "note.mp3" }] as const },
    { files: [{ bucket: "voices", key: "no-such-file.mp3" }] as const },
    { cover: { bucket: "voices", key: "face.jpg" } },
  ].map((other) => Effect.flip(call(importBook, { ...book, ...other })));
  const refused = await worker(state)(Effect.all(imports));
  assert.ok(refused._tag === "Success", JSON.stringify(refused));
  for (const failure of refused.success) {
    assert.ok(failure instanceof OtherBucket, JSON.stringify(failure));
    assert.equal(failure.bucket, "voices");
    // The same words whether the file is there or not.
    assert.equal(failure.message, refused.success[0]?.message);
    assert.match(failure.message, /importBuckets/u);
  }
  const named = worker(state, { importBuckets: ["voices"] });
  const taken = await named(
    call(importBook, {
      ...book,
      files: [{ bucket: "voices", key: "note.mp3" }],
    })
  );
  assert.equal(taken._tag, "Success");
});

const IMPORTED = {
  asin: "B0EXAMPLE2",
  authors: ["Ada Author"],
  chapters: [{ length_ms: 1000, start_ms: 0, title: "One" }],
  cover: { bucket: "media", key: "cover.jpg" },
  files: [{ bucket: "media", key: "a.mp3", title: "Part One" }] as const,
  summary: "By the sea.",
  title: "Tidewater",
};

test("a book taken out is put in again as it was, an imported one too, without a new copy", async () => {
  const state = world({
    stored: new Set([
      "media/a.mp3",
      "media/cover.jpg",
      "media/audible/B000000003/book.m4b",
      "media/audible/B000000003/cover.jpg",
    ]),
  });
  const result = await worker(state)(
    Effect.gen(function* takingOut() {
      const imported = yield* call(importBook, IMPORTED);
      const copied = yield* call(addBook, { asin: "B000000003" });
      const rounds = [];
      for (const before of [imported, copied]) {
        yield* call(removeBook, { asin: before.asin });
        // Taken out twice, its record still has the book.
        const removed = yield* call(removeBook, { asin: before.asin });
        const back = yield* call(addBook, { asin: before.asin });
        rounds.push({ back, before, removed });
      }
      return rounds;
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  for (const { back, before, removed } of result.success) {
    assert.equal(removed.status, "skipped");
    assert.equal(removed.feed, undefined);
    assert.deepEqual(removed.book, before.book);
    assert.deepEqual(
      { ...back, tried_at: null },
      { ...before, tried_at: null }
    );
  }
  assert.equal(state.downloads.get("B000000003"), 1, "not copied again");
  assert.equal(state.downloads.has("B0EXAMPLE2"), false);
});

const FILES = [
  "media/a.mp3",
  "media/cover.jpg",
  "media/other.mp3",
  "media/audible/B000000003/book.m4b",
  "media/audible/B000000003/cover.jpg",
];

test("an imported book whose files are away, or that storage says nothing of, stays on its record", async () => {
  const state = world({ stored: new Set(FILES) });
  const result = await worker(state)(
    Effect.gen(function* away() {
      const before = yield* call(importBook, IMPORTED);
      yield* call(removeBook, { asin: before.asin });
      state.stored.delete("media/a.mp3");
      const missing = yield* Effect.flip(call(addBook, { asin: before.asin }));
      state.stored.add("media/a.mp3");
      state.silent = true;
      const silent = yield* Effect.flip(call(addBook, { asin: before.asin }));
      state.silent = false;
      // Agents pass the marketplace, as the skill tells them: it names nobody's copy.
      const back = yield* call(addBook, {
        asin: before.asin,
        marketplace: "us",
      });
      return { back, before, missing, silent };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { back, before, missing, silent } = result.success;
  assert.ok(missing instanceof CopyFailed && silent instanceof CopyFailed);
  assert.match(missing.reason, /storage does not have its files/u);
  assert.match(silent.reason, /storage did not say/u);
  assert.equal(back.status, "ready");
  assert.deepEqual(back.book, before.book);
  assert.equal(state.downloads.size, 0, "nothing came from Audible");
});

for (const ends of ["fails", "is not done"] as const) {
  test(`another account's copy that ${ends} loses nothing of the book that was taken out`, async () => {
    const state = world({
      ids: withHome(),
      stored: new Set(FILES),
    });
    const result = await worker(state)(
      Effect.gen(function* trying() {
        const imported = yield* call(importBook, IMPORTED);
        const copied = yield* call(addBook, { asin: "B000000003" });
        const rounds = [];
        for (const before of [imported, copied]) {
          const { asin } = before;
          yield* call(removeBook, { asin });
          if (ends === "fails") {
            state.failing.add(asin);
          } else {
            state.readyAfter = 9;
          }
          yield* call(addBook, { account: "home", asin }).pipe(Effect.result);
          const { books } = yield* call(listBooks, {});
          const tried = books.find((each) => each.asin === asin);
          // Taken out again while it is so, and wanted again.
          const removed = yield* call(removeBook, { asin });
          const back = yield* call(addBook, { asin });
          rounds.push({ back, before, removed, tried });
        }
        return rounds;
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    for (const { back, before, removed, tried } of result.success) {
      assert.equal(tried?.status, ends === "fails" ? "failed" : "copying");
      assert.equal(tried.account, "home");
      assert.deepEqual(tried.kept?.book, before.book);
      assert.equal(tried.kept?.account_id, before.account_id);
      assert.equal(removed.account_id, before.account_id);
      assert.deepEqual(removed.book, before.book);
      assert.deepEqual(
        { ...back, tried_at: null },
        { ...before, tried_at: null }
      );
    }
  });
}

test("a new copy that fails because storage lost the files keeps the book, and one that is made replaces it", async () => {
  const state = world({ stored: new Set(FILES) });
  const asin = "B000000003";
  const result = await worker(state)(
    Effect.gen(function* lost() {
      const before = yield* call(addBook, { asin });
      yield* call(removeBook, { asin });
      state.stored.delete("media/audible/B000000003/book.m4b");
      state.failing.add(asin);
      yield* Effect.flip(call(addBook, { asin }));
      state.stored.add("media/audible/B000000003/book.m4b");
      const back = yield* call(addBook, { asin });
      yield* call(removeBook, { asin });
      state.stored.delete("media/audible/B000000003/book.m4b");
      state.failing.delete(asin);
      const fresh = yield* call(addBook, { asin });
      return { back, before, fresh };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { back, before, fresh } = result.success;
  assert.deepEqual(back.book, before.book);
  assert.equal(fresh.status, "ready");
  assert.equal(fresh.kept, undefined);
  assert.equal(fresh.book?.added_at, before.book?.added_at);
});

test("an import over a book that was taken out hands it back", async () => {
  const state = world({ stored: new Set(FILES) });
  const result = await worker(state)(
    Effect.gen(function* replacing() {
      const before = yield* call(importBook, IMPORTED);
      yield* call(removeBook, { asin: before.asin });
      const after = yield* call(importBook, {
        asin: before.asin,
        files: [{ bucket: "media", key: "other.mp3" }],
        title: "Another edition",
      });
      // What it handed back goes in again, but for what storage says of each file.
      assert.ok(after.before !== undefined);
      const [file] = after.before.files;
      assert.ok(file !== undefined);
      const { bytes: _bytes, content_type: _type, ...named } = file;
      yield* call(removeBook, { asin: before.asin });
      const back = yield* call(importBook, { ...after.before, files: [named] });
      return { after, back, before };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { after, back, before } = result.success;
  assert.deepEqual(back.book, before.book);
  assert.equal(before.before, undefined);
  assert.deepEqual(after.before, before.book);
  assert.equal(after.book?.title, "Another edition");
});

test("an imported book taken out while another account's copy is made is not replaced by it", async () => {
  const state = world({ stored: new Set(FILES) });
  const { asin } = IMPORTED;
  const result = await worker(
    state,
    {},
    call(removeBook, { asin }).pipe(Effect.ignore)
  )(
    Effect.gen(function* racing() {
      const before = yield* call(importBook, IMPORTED);
      state.during = "copy";
      const ended = yield* call(addBook, { account: "work", asin });
      state.during = null;
      return { before, ended };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { before, ended } = result.success;
  assert.equal(ended.status, "skipped");
  assert.deepEqual(ended.book, before.book);
});

test("a book is being copied from the first call on, so no import comes in while Audible is asked", async () => {
  const state = world({ stored: new Set(FILES) });
  const { asin } = IMPORTED;
  const seen: unknown[] = [];
  const result = await worker(
    state,
    {},
    call(importBook, IMPORTED).pipe(
      Effect.flip,
      Effect.map((failure) => seen.push(failure)),
      Effect.ignore
    )
  )(
    Effect.suspend(() => {
      state.during = "copy";
      return call(addBook, { asin });
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(seen[0] instanceof AlreadyInFeed, JSON.stringify(seen));
  assert.equal(result.success.status, "ready");
  assert.equal(result.success.account_id, WORK_ID);
});

test("an import looks at the book again once storage has answered: a copy begun meanwhile is left alone", async () => {
  const state = world({ readyAfter: 9, stored: new Set(FILES) });
  const { asin } = IMPORTED;
  const result = await worker(
    state,
    {},
    call(addBook, { asin }).pipe(Effect.ignore)
  )(
    Effect.gen(function* racing() {
      state.during = "storage";
      const refused = yield* Effect.flip(call(importBook, IMPORTED));
      const { books } = yield* call(listBooks, {});
      return { books, refused };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success.refused instanceof AlreadyInFeed);
  assert.equal(result.success.books[0]?.status, "copying");
});

const NEWER = {
  asin: IMPORTED.asin,
  files: [{ bucket: "media", key: "other.mp3" }] as const,
  title: "Another edition",
};

/** A book imported while a call that looked at it before waits for connect or storage. */
for (const waits of ["connect", "storage"] as const) {
  test(`a book imported while a call to add it waits for ${waits} stays as it was imported`, async () => {
    const state = world({ stored: new Set(FILES) });
    const { asin } = IMPORTED;
    const result = await worker(
      state,
      {},
      call(importBook, NEWER).pipe(Effect.ignore)
    )(
      Effect.gen(function* racing() {
        if (waits === "storage") {
          yield* call(importBook, IMPORTED);
          yield* call(removeBook, { asin });
        }
        state.during = waits;
        return yield* call(addBook, { asin });
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success.status, "ready");
    assert.equal(result.success.book?.title, "Another edition");
    assert.equal(state.downloads.size, 0);
  });
}

for (const waits of ["connect", "storage"] as const) {
  test(`a book imported and taken out while a call to add it waits for ${waits} keeps its own record`, async () => {
    const state = world({ stored: new Set(FILES) });
    const { asin } = IMPORTED;
    const result = await worker(
      state,
      {},
      call(importBook, NEWER).pipe(
        Effect.andThen(call(removeBook, { asin })),
        Effect.ignore
      )
    )(
      Effect.gen(function* racing() {
        if (waits === "storage") {
          yield* call(importBook, IMPORTED);
          yield* call(removeBook, { asin });
        }
        state.during = waits;
        const asked = yield* call(addBook, { asin });
        const back = yield* call(addBook, { asin });
        return { asked, back };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { asked, back } = result.success;
    // Taking it out was the later word: the call that waited changes nothing.
    assert.equal(asked.status, "skipped");
    assert.equal(asked.book?.title, NEWER.title);
    assert.equal(back.status, "ready");
    assert.equal(back.book?.title, NEWER.title);
    assert.equal(state.downloads.size, 0);
  });
}

test("two calls that make a book's first record at once: the later one starts from the other's", async () => {
  const asin = "B000000009";
  const failed = (title: string) => ({
    asin,
    status: "failed" as const,
    title,
  });
  const state = memoryState();
  let raced = false;
  const services = Layer.provideMerge(
    keyValueStore({ scope: SCOPE }),
    testLayer({
      // Between the look that finds no record and the write of the first one, another call's lands.
      intercept: ({ functionId }, proceed) =>
        Effect.suspend(() => {
          if (functionId === stateSwap.id && !raced) {
            raced = true;
            state(stateSet.id, {
              key: `book/${asin}`,
              scope: SCOPE,
              value: JSON.stringify(failed("first")),
            });
          }
          return proceed;
        }),
      state,
    })
  );
  const { after, before } = await Effect.runPromise(
    change(asin, (since) =>
      failed(`${since?.title ?? "none"}, then second`)
    ).pipe(Effect.provide(services))
  );
  assert.ok(raced);
  assert.equal(before?.title, "first");
  assert.equal(after.title, "first, then second");
});

/** What ends another account's copy: a call that waited for it, or a sync that looks at it again. */
const ENDS = [
  {
    waits: "copy" as const,
    what: "the call that asked for it",
    run: (asin: string) => call(addBook, { account: HOME.account, asin }),
  },
  {
    waits: "library" as const,
    what: "a sync",
    run: () => call(sync, {}),
  },
];

for (const { run, waits, what } of ENDS) {
  test(`an imported book put back while another account's copy runs stays when ${what} ends it`, async () => {
    const { asin } = IMPORTED;
    const state = world({ ids: withHome(), stored: new Set(FILES) });
    const result = await worker(
      state,
      { copy: "all" },
      call(removeBook, { asin }).pipe(
        Effect.andThen(call(addBook, { asin })),
        Effect.ignore
      )
    )(
      Effect.gen(function* racing() {
        const before = yield* call(importBook, IMPORTED);
        state.readyAfter = 2;
        yield* call(addBook, { account: HOME.account, asin });
        state.during = waits;
        yield* run(asin);
        const { books } = yield* call(listBooks, {});
        return { before, books };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { before, books } = result.success;
    assert.equal(books[0]?.status, "ready");
    assert.equal(books[0].account_id, undefined);
    assert.deepEqual(books[0].book, before.book);
  });
}

test("a book imported right after a sync looked at its failed copy is not copied over", async () => {
  const { asin } = IMPORTED;
  const state = world({ stored: new Set(FILES) });
  const imported: unknown[] = [];
  const result = await worker(
    state,
    {},
    call(importBook, IMPORTED).pipe(
      Effect.map((entry) => imported.push(entry.status)),
      Effect.ignore
    )
  )(
    Effect.gen(function* racing() {
      yield* call(stateSet, {
        key: `book/${asin}`,
        scope: SCOPE,
        value: JSON.stringify({
          account: "work",
          account_id: WORK_ID,
          asin,
          marketplace: "us",
          status: "failed",
          title: "Tidewater",
          // More than an hour ago, so the sync tries it again.
          tried_at: "2026-01-01T00:00:00.000Z",
        }),
      });
      state.during = "record";
      yield* call(sync, {});
      return yield* call(listBooks, {});
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(imported, ["ready"]);
  const [book] = result.success.books;
  assert.equal(book?.status, "ready");
  assert.equal(book.book?.files[0]?.key, "a.mp3");
  assert.equal(state.downloads.size, 0, "nothing came from Audible");
});

test("a book whose first copy failed, or whose files are gone, is asked for the account and marketplace it had", async () => {
  const state = world({ ids: withHome(), stored: new Set(FILES) });
  const failed = "B000000004";
  const gone = "B000000003";
  const result = await worker(state)(
    Effect.gen(function* together() {
      const from = { account: HOME.account, marketplace: "de" as const };
      state.failing.add(failed);
      yield* Effect.flip(call(addBook, { ...from, asin: failed }));
      state.failing.delete(failed);
      const again = yield* call(addBook, { asin: failed });
      yield* call(addBook, { ...from, asin: gone });
      yield* call(removeBook, { asin: gone });
      state.stored.delete(`media/audible/${gone}/book.m4b`);
      const copied = yield* call(addBook, { asin: gone });
      yield* call(removeBook, { asin: gone });
      // The name is another account's since: no copy is made for that one, nor for the default.
      state.ids.set(HOME.account, "c1d2e3f4-0a1b-4c2d-8e3f-5a6b7c8d9e0f");
      const refused = yield* Effect.flip(call(addBook, { asin: gone }));
      const { books } = yield* call(listBooks, {});
      return { again, books, copied, refused };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { again, books, copied, refused } = result.success;
  for (const book of [again, copied]) {
    assert.equal(book.status, "ready");
    assert.equal(book.account_id, HOME.id);
    assert.equal(book.marketplace, "de");
  }
  for (const asin of [failed, gone]) {
    assert.deepEqual(state.askedFor.get(asin), ["home", "home"]);
    assert.deepEqual(state.asked.get(asin), ["de", "de"]);
  }
  assert.ok(refused instanceof CopyFailed);
  assert.match(refused.reason, /name the account/u);
  const left = books.find(({ asin }) => asin === gone);
  assert.equal(left?.status, "skipped");
  assert.deepEqual(left.book, copied.book);
});

test("an import while storage does not answer says so, not that the file is missing", async () => {
  const state = world({ silent: true, stored: new Set(FILES) });
  const result = await worker(state)(Effect.flip(call(importBook, IMPORTED)));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success instanceof StorageSilent);
  assert.match(result.success.message, /did not say whether it has media\//u);
});

test("a copy that ends after its book was taken out does not bring it back, and is there when it is wanted", async () => {
  const state = world({
    stored: new Set([
      "media/audible/B000000003/book.m4b",
      "media/audible/B000000003/cover.jpg",
    ]),
  });
  const result = await worker(
    state,
    {},
    // While the audible worker makes the copy, the person takes the book out.
    call(removeBook, { asin: "B000000003" }).pipe(Effect.ignore)
  )(
    Effect.gen(function* racing() {
      state.readyAfter = 2;
      yield* call(addBook, { asin: "B000000003" });
      state.during = "copy";
      const ended = yield* call(addBook, { asin: "B000000003" });
      state.during = null;
      const { books } = yield* call(listBooks, {});
      const back = yield* call(addBook, { asin: "B000000003" });
      return { back, books, ended };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { back, books, ended } = result.success;
  assert.equal(ended.status, "skipped");
  assert.equal(ended.feed, undefined);
  assert.equal(books[0]?.status, "skipped");
  assert.equal(back.status, "ready");
  assert.equal(state.downloads.get("B000000003"), 2, "not copied again");
});

test("a book taken out stays out of the sync, is handed back, and keeps its files", async () => {
  const state = world({ library: ["B000000003"] });
  const run = worker(state, { copy: "all" });
  const result = await run(
    Effect.gen(function* removing() {
      yield* call(addBook, { asin: "B000000003" });
      const removed = yield* call(removeBook, { asin: "B000000003" });
      const synced = yield* call(sync, {});
      return { removed, synced };
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { removed, synced } = result.success;
  assert.equal(removed.status, "skipped");
  assert.equal(removed.book?.files.length, 1);
  assert.deepEqual(synced.started, []);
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
    account: "work",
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

test("a new book is copied when the setting names its account by the name Connections shows, and not for another's", async () => {
  const titles = new Map([
    ["mine", "work"],
    ["hers", "home"],
  ]);
  const started = async (account: string) => {
    const result = await worker(world({ titles }), { account })(
      call(onNewBook, purchase("B000000041", "owned"), delivered)
    );
    assert.ok(result._tag === "Success");
    return result.success.started;
  };
  assert.equal(await started("mine"), true);
  assert.equal(await started("work"), true);
  assert.equal(await started("hers"), false);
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

const HOME_ID = "8b3e6c1a-2f4d-4a7b-9e05-1c6d3f2a8b71";
const OFFICE_ID = "f2a9d4c7-6e1b-4d38-8a2c-5b7e0f9c3d16";
const NEW_HOME_ID = "4c7f2e9b-1a3d-4f6c-8b52-9d0e6a1c7f38";

test("a ready book is reused for its account after a rename, and copied for any other account or marketplace", async () => {
  const state = world({ ids: new Map([["home", HOME_ID]]) });
  const run = worker(state);
  const asin = "B000000071";
  const add = (account: string, marketplace: "de" | "us" = "us") =>
    call(addBook, { account, asin, marketplace });
  const result = await run(
    Effect.gen(function* adding() {
      const made = yield* add("home");
      // Renamed: the same account, by connect's id, under its new name.
      state.ids.delete("home");
      state.ids.set("family", HOME_ID);
      const renamed = yield* add("family");
      const afterRename = state.downloads.get(asin);
      // The old name given to another account: not the copy of the account that had it.
      state.ids.set("home", NEW_HOME_ID);
      const reusedName = yield* add("home");
      const afterReuse = state.downloads.get(asin);
      state.ids.set("office", OFFICE_ID);
      const office = yield* add("office");
      const afterOffice = state.downloads.get(asin);
      const german = yield* add("office", "de");
      return {
        afterOffice,
        afterRename,
        afterReuse,
        german,
        made,
        office,
        renamed,
        reusedName,
      };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  const { success } = result;
  assert.equal(success.made.account_id, HOME_ID);
  assert.equal(success.made.account, "home");
  assert.equal(success.made.marketplace, "us");
  assert.equal(
    success.afterRename,
    1,
    "the renamed account is served its copy"
  );
  assert.equal(success.renamed.account_id, HOME_ID);
  assert.equal(success.afterReuse, 2, "the reused name is copied for itself");
  assert.equal(success.reusedName.account_id, NEW_HOME_ID);
  assert.equal(success.afterOffice, 3, "another account is copied for itself");
  assert.equal(success.office.account_id, OFFICE_ID);
  assert.equal(state.downloads.get(asin), 4, "another marketplace too");
  assert.equal(success.german.marketplace, "de");
  assert.deepEqual(state.asked.get(asin), ["us", "us", "us", "de"]);
});

test("a ready book recorded without its account is copied again when added", async () => {
  const state = world({ stored: new Set(["media/imported/B000000072.mp3"]) });
  const run = worker(state);
  const result = await run(
    Effect.gen(function* adding() {
      yield* call(importBook, {
        asin: "B000000072",
        files: [{ bucket: "media", key: "imported/B000000072.mp3" }],
        title: "Brought over",
      });
      return yield* call(addBook, { asin: "B000000072" });
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(state.downloads.get("B000000072"), 1);
  assert.equal(result.success.account_id, WORK_ID);
});

const REUSED_HOME_ID = "2e6b9a1f-7c3d-4b58-a0e4-6f1d8c2b9a37";

/** One book's record, as the feeds list it. */
const entry = (asin: string) =>
  call(listBooks, {}).pipe(
    Effect.map(({ books }) => books.find((book) => book.asin === asin))
  );

test("a reused account name is not counted as already copied, by the sync or by a purchase", async () => {
  const asin = "B000000081";
  const state = world({
    ids: new Map([["home", HOME_ID]]),
    library: [asin],
  });
  const run = worker(state, { account: "home", copy: "all" });
  const result = await run(
    Effect.gen(function* reusing() {
      yield* call(sync, {});
      const first = yield* entry(asin);
      // The name home is given to another account: its library is not the copy already made.
      state.ids.set("home", NEW_HOME_ID);
      const event = yield* call(
        onNewBook,
        { input: { ...purchase(asin, "owned").input, account: "home" } },
        delivered
      );
      const second = yield* entry(asin);
      state.ids.set("home", REUSED_HOME_ID);
      yield* call(sync, {});
      const third = yield* entry(asin);
      return { event, first, second, third };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  const { event, first, second, third } = result.success;
  assert.equal(first?.account_id, HOME_ID);
  assert.deepEqual(event, { started: true });
  assert.equal(second?.account_id, NEW_HOME_ID);
  assert.equal(third?.account_id, REUSED_HOME_ID);
  assert.equal(third?.status, "ready");
  assert.equal(state.downloads.get(asin), 3, "copied for each account");
});

test("a book whose marketplace changed is not counted as already copied, by the sync or by a purchase", async () => {
  const asin = "B000000082";
  const state = world({ library: [asin] });
  const run = worker(state, { copy: "all" });
  const result = await run(
    Effect.gen(function* moving() {
      yield* call(sync, {});
      // The library now has the book in another marketplace.
      state.owned.set(asin, "de");
      yield* call(sync, {});
      const synced = yield* entry(asin);
      const event = yield* call(onNewBook, purchase(asin, "owned"), delivered);
      const bought = yield* entry(asin);
      return { bought, event, synced };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(result.success.synced?.marketplace, "de");
  assert.deepEqual(result.success.event, { started: true });
  assert.equal(result.success.bought?.marketplace, "us");
  assert.deepEqual(state.asked.get(asin), ["us", "de", "us"]);
});

test("an unfinished copy started for home is resumed only for home, never completed as the default account", async () => {
  const asin = "B000000083";
  const stranded = "B000000084";
  const state = world({
    ids: new Map([
      ["home", HOME_ID],
      ["work", WORK_ID],
    ]),
    readyAfter: 3,
  });
  // The sync's account is the default, work.
  const run = worker(state, { copy: "new" });
  const result = await run(
    Effect.gen(function* resuming() {
      const started = yield* call(addBook, {
        account: "home",
        asin,
        wait_seconds: 0,
      });
      // The default account asking for the same book does not take over home's copy.
      const asWork = yield* Effect.result(call(addBook, { asin }));
      yield* call(sync, {});
      yield* call(sync, {});
      const done = yield* entry(asin);
      // A copy whose account's name is since another account's is not resumed at all.
      yield* call(addBook, { account: "home", asin: stranded });
      state.ids.set("home", NEW_HOME_ID);
      yield* call(sync, {});
      const left = yield* entry(stranded);
      return { asWork, done, left, started };
    })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  const { asWork, done, left, started } = result.success;
  assert.equal(started.status, "copying");
  assert.equal(started.account_id, HOME_ID);
  assert.ok(
    asWork._tag === "Failure" && asWork.failure instanceof CopyFailed,
    "work does not take over home's copy"
  );
  assert.equal(done?.status, "ready");
  assert.equal(done?.account, "home");
  assert.equal(done?.account_id, HOME_ID);
  assert.deepEqual(state.askedFor.get(asin), ["home", "home", "home"]);
  assert.equal(left?.status, "copying");
  assert.equal(left?.account_id, HOME_ID);
  assert.deepEqual(state.askedFor.get(stranded), ["home"]);
});

/** What starts copies by itself, and what it waits for between looking at a book and copying it. */
const BY_ITSELF = [
  {
    run: Effect.asVoid(call(sync, {})),
    waits: "library" as const,
    what: "a sync",
  },
  {
    run: Effect.asVoid(
      call(onNewBook, purchase("B000000003", "owned"), delivered)
    ),
    waits: "connect" as const,
    what: "a purchase",
  },
];

for (const { run, waits, what } of BY_ITSELF) {
  test(`a book taken out while ${what} is under way stays out`, async () => {
    const asin = "B000000003";
    const state = world({
      ids: withHome(),
      library: [asin],
      stored: new Set(FILES),
    });
    const result = await worker(
      state,
      { copy: "all" },
      call(removeBook, { asin }).pipe(Effect.ignore)
    )(
      Effect.gen(function* racing() {
        // The feeds have home's copy, so the default account would get its own.
        yield* call(addBook, { account: "home", asin });
        state.during = waits;
        yield* run;
        state.during = null;
        const { books } = yield* call(listBooks, {});
        return books;
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const [book] = result.success;
    assert.equal(book?.status, "skipped");
    assert.equal(book.account, "home");
    assert.equal(state.downloads.get(asin), 1);
  });
}

test("a write refuses a field it does not take, by its name", () => {
  // As an agent's call arrives: plain JSON. A feed's token named by a misspelt book would be the
  // library's.
  const asin = "B000000003";
  const file = { bucket: "media", key: "one.mp3" };
  const read = Schema.decodeUnknownSync;
  const refused = [
    [() => read(addBook.input)({ asin, force: true }), "force"],
    [
      () => read(removeBook.input)({ asin, delete_files: true }),
      "delete_files",
    ],
    [
      () =>
        read(importBook.input)({
          asin,
          files: [{ ...file, bytes: 5 }],
          title: "One",
        }),
      "files\\[0\\]\\.bytes",
    ],
    [() => read(sync.input)({ asin }), "asin"],
    [() => read(mintToken.input)({ book: asin }), "book"],
    [() => read(revokeToken.input)({ book: asin }), "book"],
  ] as const;
  for (const [asking, field] of refused) {
    assert.throws(asking, new RegExp(`it takes no field ${field}`, "u"));
  }
});

test("an import takes a date for every day there is, and for no other", () => {
  const files = [{ bucket: "media", key: "one.mp3" }];
  const read = Schema.decodeUnknownOption(importBook.input);
  const takes = (added_at: string) =>
    Option.isSome(read({ added_at, asin: "B000000003", files, title: "One" }));
  const DAY = 24 * 60 * 60 * 1000;
  // A century that is no leap year, one that is, and the years around both.
  for (const [from, to] of [
    ["1896-01-01", "1905-01-01"],
    ["1996-01-01", "2029-01-01"],
  ] as const) {
    for (let at = Date.parse(from); at < Date.parse(to); at += DAY) {
      const date = new Date(at).toISOString();
      assert.ok(takes(date), date);
    }
  }
  for (const day of [
    "2026-02-29",
    "2026-02-31",
    "1900-02-29",
    "2026-04-31",
    "2026-06-31",
    "2026-09-31",
    "2026-11-31",
    "2026-01-32",
    "2026-13-01",
    "2026-00-10",
    "2026-05-00",
  ]) {
    assert.equal(takes(`${day}T00:00:00Z`), false, day);
  }
});

test("a purchase with a field this worker does not know yet is still read", () => {
  const { input } = purchase("B000000003", "owned");
  const read = Schema.decodeUnknownSync(onNewBook.input)({
    input: { ...input, sample: true },
    observer: "one",
  });
  assert.deepEqual(read, { input });
});
