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
import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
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
import { syncLive } from "../src/sync.ts";

const defaults = {
  account: "",
  checkEveryMinutes: 60,
  copy: "new" as "new" | "all" | "none",
  parallelCopies: 2,
  privateAddress: "https://localhost:8443",
  title: "Audiobooks",
  waitSeconds: 20,
};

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
  /** The account each download asked for by name, in order, per ASIN. */
  readonly askedFor: Map<string, (string | undefined)[]>;
  readonly stored: Set<string>;
  readonly deleted: string[];
  /** Connect's id of each account by its name now; the default account is `work`. */
  readonly ids: Map<string, string>;
}

const WORK_ID = "0d7a1f3e-5b2c-4e8a-9f61-3c4b2a1d0e9f";

const world = (extra: Partial<World> = {}): World => ({
  asked: new Map(),
  askedFor: new Map(),
  breaking: new Set(),
  deleted: [],
  downloads: new Map(),
  failing: new Set(),
  ids: new Map([["work", WORK_ID]]),
  refusing: new Set(),
  library: [],
  owned: new Map(),
  readyAfter: 1,
  stored: new Set(),
  ...extra,
});

const worker = (state: World, options: Partial<typeof defaults> = {}) => {
  const standIns = serve(
    implement(getAccount, ({ account, service }) => {
      const found = {
        account: account ?? "work",
        connected_at: "2026-01-01T00:00:00.000Z",
        default: account === undefined,
        identity: { id: "1", name: "someone@example.com" },
        labels: [],
        scopes: [],
        service,
        services: [service],
        sign_in_url: `http://127.0.0.1:3111/connect/start?service=${service}`,
        status: "connected" as const,
      };
      const id = state.ids.get(account ?? "work");
      // A connect from before ids answers none.
      return Effect.succeed(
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
      return Effect.succeed(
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

test("a new book is taken as the engine delivers it, with the engine's own fields", async () => {
  const anything = defineFunction({ ...onNewBook, input: Schema.Json });
  const result = await worker(world())(
    call(
      anything,
      {
        ...purchase("B000000024", "owned"),
        activation_id: "a-1",
        caller: { worker: "audible" },
        duration_ms: 1,
        function_id: "audible::on-purchase",
        invocation_id: "i-1",
        namespace: "default",
        observer_id: NEW_BOOKS_OBSERVER,
        output: purchase("B000000024", "owned").input,
        started_at_ms: 1,
        status: "success",
      },
      delivered
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.started, true);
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
