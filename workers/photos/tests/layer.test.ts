// The layer on a test worker with an in-memory library behind it, served under the backend
// contract as any library worker would serve it: routing, ids, the account a library is given,
// failures passed on, and the event an add raises. No engine, no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Clock, Deferred, Effect, Fiber, Layer, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  memoryState,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker, MemoryState, TestLayerOptions } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";

import { backend } from "../src/backend.ts";
import {
  add,
  Added,
  addToAlbum,
  get,
  list,
  listAlbums,
  listLibraries,
  look,
  search,
} from "../src/contracts.ts";
import {
  addLive,
  addToAlbumLive,
  createAlbumLive,
  getLive,
  listAlbumsLive,
  listLibrariesLive,
  listLive,
  onAddedLive,
  removeFromAlbumLive,
  searchLive,
} from "../src/handlers.ts";
import { cursorOf } from "../src/ids.ts";
import { lookLive } from "../src/look.ts";
import {
  deleteAlbum,
  deleteForGood,
  edit,
  emptyTrash,
  getOriginal,
  joinSharedAlbum,
  leaveSharedAlbum,
  listFavourites,
  listMemories,
  listPeople,
  renameAlbum,
  searchPlaces,
  setPartnerSharing,
  share,
  trash,
  update,
} from "../src/planned-contracts.ts";
import { plannedLive } from "../src/planned.ts";
import { settings } from "../src/settings.ts";
import { BackendFailed, NotFound, NotOffered } from "../src/shapes.ts";
import type { BackendPhoto } from "../src/shapes.ts";
import { forgetVersions, functionsInfo } from "../src/versions.ts";
import { Seen } from "../src/watch-record.ts";
import { poll } from "../src/watch.ts";

const memory = backend("test-library");

/** What the in-memory library is asked: the input of one of its functions that takes one. */
type Asked = (typeof memory)[Exclude<
  keyof typeof memory,
  "version"
>] extends infer Spec
  ? Spec extends FunctionSpec<infer I, infer _O, infer _E>
    ? I
    : never
  : never;
const next = backend("next-library");

/** The layer's ids of the in-memory library, and of the one that is not running. */
const home = (own: string) => `home:test-library:personal:${own}`;
const away = (own: string) => `away:absent-library:-:${own}`;

const photo = (id: string): BackendPhoto => ({
  description: null,
  filename: `${id}.jpg`,
  height: 3024,
  id,
  link: `https://photos.example.com/${id}`,
  mime_type: "image/jpeg",
  taken_at: "2026-07-14T18:02:11Z",
  type: "PHOTO",
  width: 4032,
});

// The photos of the in-memory library of the test running now, to change it from outside.
let current = new Map<string, BackendPhoto>();
// The most the in-memory library answers a page, whatever was asked.
let shortPages = Number.POSITIVE_INFINITY;

// An in-memory library under the contract: what it was asked, and what it holds.
/** The photos of a fresh in-memory library: one, p1. */
const freshPhotos = () => new Map<string, BackendPhoto>([["p1", photo("p1")]]);

const library = (photos = freshPhotos()) => {
  const asked: { id: string; input: Partial<Asked> }[] = [];
  current = photos;
  const albums = new Map<string, string[]>([["a1", ["p1"]]]);
  // As it would arrive through an engine: JSON, so a field left undefined is not there.
  const note = (id: string, input: Asked) =>
    asked.push({
      id,
      input: Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== undefined)
      ),
    });
  const served = serve(
    implement(memory.add, (input) =>
      Effect.sync(() => {
        note(memory.add.id, input);
        const made = photo(`p${photos.size + 1}`);
        photos.set(made.id, made);
        if (input.album_id !== undefined) {
          albums.get(input.album_id)?.push(made.id);
        }
        return made;
      })
    ),
    implement(memory.version, () =>
      Effect.succeed({ contract: "photos-backend" as const, version: 1 })
    ),
    implement(memory.get, (input) => {
      note(memory.get.id, input);
      if (input.id === "quota") {
        return Effect.fail(
          new BackendFailed({
            code: "quota_exceeded",
            reason: "too many reads today",
          })
        );
      }
      const found = photos.get(input.id);
      return found === undefined
        ? Effect.fail(new NotFound({ id: input.id, what: "photo" }))
        : Effect.succeed(found);
    }),
    implement(memory.list, (input) =>
      Effect.sync(() => {
        note(memory.list.id, input);
        // The most recently added first, a page at a time; the token is where the next starts.
        const ids = (
          input.album_id === undefined
            ? [...photos.keys()]
            : (albums.get(input.album_id) ?? [])
        ).toReversed();
        const from = Number(input.cursor ?? "0");
        // A library may answer fewer than asked, as Google's may.
        const to = from + Math.min(input.limit ?? 25, shortPages);
        return {
          next_cursor: to < ids.length ? String(to) : null,
          partial: {
            reason: "only what this app added",
            route: "the library's own pages",
          },
          photos: ids.slice(from, to).flatMap((id) => photos.get(id) ?? []),
        };
      })
    ),
    implement(memory.search, (input) => {
      note(memory.search.id, input);
      return input.text === undefined
        ? Effect.succeed({ next_cursor: null, partial: null, photos: [] })
        : Effect.fail(
            new NotOffered({
              capability: "searching by words",
              route: "the library's own pages",
              why: "not_in_api",
            })
          );
    }),
    implement(memory.listAlbums, (input) =>
      Effect.sync(() => {
        note(memory.listAlbums.id, input);
        return {
          albums: [...albums].map(([id, members]) => ({
            id,
            item_count: members.length,
            link: null,
            title: "Garden",
          })),
          next_cursor: null,
          partial: null,
        };
      })
    ),
    implement(memory.createAlbum, (input) =>
      Effect.sync(() => {
        note(memory.createAlbum.id, input);
        return { id: "a2", item_count: 0, link: null, title: input.title };
      })
    ),
    implement(memory.addToAlbum, (input) =>
      Effect.sync(() => {
        note(memory.addToAlbum.id, input);
        return { count: input.photo_ids.length };
      })
    ),
    implement(memory.removeFromAlbum, (input) =>
      Effect.sync(() => {
        note(memory.removeFromAlbum.id, input);
        return { count: input.photo_ids.length };
      })
    )
  );
  return { asked, served };
};

type Settings = Layer.Success<typeof configured>;

const settingsWith = (maxDue: number) =>
  settings.of({
    callSeconds: 10,
    default: "home",
    libraries: {
      away: { backend: "absent-library" },
      home: { account: "personal", backend: "test-library" },
      later: { backend: "next-library" },
      odd: { backend: "odd-library" },
    },
    maxDue,
    raiseAttempts: 3,
    watchSeconds: 0,
  });
const configured = settingsWith(1000);

/** What a run shares with another: the library's photos and iii's state, for a restart or a second copy. */
interface Shared {
  readonly photos?: Map<string, BackendPhoto>;
  readonly state?: MemoryState;
  readonly maxDue?: number;
  /** Around every call that does not fail as `failCall` says: hold it, or change state first. */
  readonly intercept?: TestLayerOptions["intercept"];
}

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker | Settings>,
  observers = 0,
  failCall?: {
    readonly functionId: string;
    readonly code: string;
    /** Fail only this many calls, then let them through. Every call unless given. */
    readonly times?: number;
  },
  shared: Shared = {}
) => {
  let failed = 0;
  forgetVersions();
  const announced: unknown[] = [];
  const { asked, served } = library(shared.photos);
  const settled =
    shared.maxDue === undefined ? configured : settingsWith(shared.maxDue);
  const events: WideEvent[] = [];
  const options: TestLayerOptions = {
    // One call made to end in the engine with a code, as a stopped or slow backend would.
    intercept: (made, proceed) => {
      if (made.functionId === "photos::on-added") {
        announced.push(made.payload);
      }
      if (
        failCall === undefined ||
        failCall.functionId !== made.functionId ||
        failed >= (failCall.times ?? Number.POSITIVE_INFINITY)
      ) {
        return shared.intercept?.(made, proceed) ?? proceed;
      }
      failed += 1;
      return Effect.fail(
        new CallFailed({
          code: failCall.code,
          functionId: made.functionId,
          message: `stand-in ${failCall.code}`,
        })
      );
    },
    onEvent: (event) => {
      events.push(event);
    },
  };
  const layer = Layer.mergeAll(
    served,
    // A library on another version of the contract: its list takes a field the layer never sends.
    serve(
      implement(
        defineFunction({
          description: "A list on another contract version.",
          id: "odd-library::photos::list",
          input: Schema.Struct({ cursor: Schema.String }),
          output: Schema.Struct({}),
        }),
        () => Effect.succeed({})
      )
    ),
    // A library a version ahead: it says photos-backend/2.
    serve(
      implement(next.version, () =>
        Effect.succeed({ contract: "photos-backend" as const, version: 2 })
      )
    ),
    // The engine's description of functions, as it answers: one it does not know is an entry
    // with `error: "not_found"`; and who observes the event.
    serve(
      implement(functionsInfo, ({ function_ids }) =>
        Effect.succeed({
          functions: function_ids.map((function_id) =>
            function_id.startsWith("absent-library")
              ? { error: "not_found", function_id }
              : { function_id, observer_count: observers }
          ),
        })
      )
    ),
    serve(
      addLive,
      getLive,
      listLive,
      searchLive,
      listAlbumsLive,
      createAlbumLive,
      addToAlbumLive,
      removeFromAlbumLive,
      listLibrariesLive,
      lookLive,
      onAddedLive,
      ...plannedLive
    ).pipe(Layer.provide(settled))
  ).pipe(
    Layer.provideMerge(
      testLayer(
        shared.state === undefined
          ? options
          : { ...options, state: shared.state }
      )
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(settled.pipe(Layer.provideMerge(layer)))
    )
  );
  return { announced, asked, events, result };
};

await test("listing goes to the default library with its account, and answers ids that lead back", async () => {
  const { asked, result } = await run(call(list, { limit: 10 }));
  assert.deepEqual(asked, [
    {
      id: "test-library::photos::list",
      input: { account: "personal", limit: 10 },
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.photos[0]?.id, home("p1"));
  assert.equal(result.success.photos[0]?.library, "home");
  assert.deepEqual(result.success.partial, {
    reason: "only what this app added",
    route: "the library's own pages",
  });
});

await test("an id goes back to its own library with the library's own id", async () => {
  const { asked, result } = await run(call(get, { id: home("p1") }));
  assert.deepEqual(asked[0], {
    id: "test-library::photos::get",
    input: { account: "personal", id: "p1" },
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.filename, "p1.jpg");
});

await test("an album's photos are listed in the album's library", async () => {
  const { asked, result } = await run(call(list, { album_id: home("a1") }));
  // With no limit named, the backend is told the layer's page size, never left to return all.
  assert.deepEqual(asked[0]?.input, {
    account: "personal",
    album_id: "a1",
    limit: 50,
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.photos.map((each) => each.id),
    [home("p1")]
  );
});

await test("adding a photo answers it in the layer's ids and raises photos::on-added", async () => {
  const { asked, events, result } = await run(
    call(add, {
      album_id: home("a1"),
      file: { bucket: "media", key: "uploads/IMG_0002.jpg" },
      filename: "IMG_0002.jpg",
      taken_at: "2026-07-15T09:00:00Z",
    })
  );
  assert.deepEqual(asked[0], {
    id: "test-library::photos::add",
    input: {
      account: "personal",
      album_id: "a1",
      file: { bucket: "media", key: "uploads/IMG_0002.jpg" },
      filename: "IMG_0002.jpg",
      taken_at: "2026-07-15T09:00:00Z",
    },
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, home("p2"));
  await Effect.runPromise(
    waitFor("photos::on-added", () =>
      events.some((each) => each.action === "photos::on-added")
    )
  );
});

await test("what a library cannot do reaches the caller as it said it, with the route", async () => {
  const { result } = await run(call(search, { text: "dog on the beach" }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotOffered");
  assert.equal(result.failure.route, "the library's own pages");
});

await test("a library missing from the settings is named, and nothing is asked", async () => {
  const { asked, result } = await run(
    call(get, { id: "attic:test-library:-:p1" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "UnknownLibrary"
  );
  assert.deepEqual(result.failure.known.toSorted(), [
    "away",
    "home",
    "later",
    "odd",
  ]);
  assert.deepEqual(asked, []);
});

await test("a library whose worker is not running is unavailable, not empty", async () => {
  const { result } = await run(call(listAlbums, { library: "away" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "LibraryUnavailable"
  );
  assert.match(result.failure.reason, /absent-library is not running/u);
});

await test("photos of another library cannot go into an album, and nothing is asked", async () => {
  const { asked, result } = await run(
    call(addToAlbum, {
      album_id: home("a1"),
      photo_ids: [home("p1"), away("p9")],
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "MixedLibraries"
  );
  assert.deepEqual(asked, []);
});

await test("the libraries come from the settings, with the default", async () => {
  const { result } = await run(call(listLibraries, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    default: "home",
    libraries: [
      { account: null, backend: "absent-library", name: "away" },
      { account: "personal", backend: "test-library", name: "home" },
      { account: null, backend: "next-library", name: "later" },
      { account: null, backend: "odd-library", name: "odd" },
    ],
    next_cursor: null,
  });
});

await test("an id that is not an id never reaches a library", async () => {
  const { asked, result } = await run(call(get, { id: home("../albums") }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(asked, []);
});

const raised = (events: WideEvent[]) =>
  events.filter((each) => each.action === "photos::on-added");

await test("nobody observing photos::on-added, the watcher asks no library", async () => {
  const { asked, result } = await run(poll, 0);
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 0);
  assert.deepEqual(asked, []);
});

await test("while observed, the watcher raises photos added elsewhere once each, with ids only", async () => {
  const { asked, events, result } = await run(
    Effect.gen(function* watched() {
      const first = yield* poll;
      // Added in the library some other way: not through photos::add.
      yield* call(memory.add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "IMG_0002.jpg",
      });
      const second = yield* poll;
      const third = yield* poll;
      return [first, second, third];
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [0, 1, 0]);
  assert.equal(
    asked.filter((each) => each.id === "test-library::photos::list").length,
    3
  );
  await Effect.runPromise(
    waitFor("the raised event", () => raised(events).length === 1)
  );
});

await test("a photo added through photos::add is not raised again by the watcher", async () => {
  const { events, result } = await run(
    Effect.gen(function* added() {
      yield* poll;
      yield* call(add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "IMG_0003.jpg",
      });
      return yield* poll;
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 0);
  await Effect.runPromise(
    waitFor("the add's event", () => raised(events).length === 1)
  );
});

await test("a burst of photos added elsewhere is read page after page, and each raised once", async () => {
  const { events, result } = await run(
    Effect.gen(function* burst() {
      yield* poll;
      yield* Effect.forEach(
        Array.from({ length: 150 }, (_, n) => n),
        (n) =>
          call(memory.add, {
            file: { base64: "AAAA", content_type: "image/jpeg" },
            filename: `IMG_${n}.jpg`,
          })
      );
      return [yield* poll, yield* poll];
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [150, 0]);
  await Effect.runPromise(
    waitFor("150 events", () => raised(events).length === 150)
  );
});

await test("an add before the first poll leaves that poll a first look, which reads one page", async () => {
  const { asked, result } = await run(
    Effect.gen(function* early() {
      yield* Effect.forEach(
        Array.from({ length: 150 }, (_, n) => n),
        (n) =>
          call(memory.add, {
            file: { base64: "AAAA", content_type: "image/jpeg" },
            filename: `IMG_${n}.jpg`,
          })
      );
      yield* call(add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "IMG_0004.jpg",
      });
      return yield* poll;
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 0);
  // A look with a record would read on past a page of photos it never listed.
  assert.equal(asked.filter(({ id }) => id === memory.list.id).length, 1);
});

await test("an album of one library and another library named is MixedLibraries, for add and list", async () => {
  const { asked, result } = await run(
    Effect.gen(function* mixed() {
      const adding = yield* Effect.result(
        call(add, {
          album_id: home("a1"),
          file: { base64: "AAAA", content_type: "image/jpeg" },
          filename: "x.jpg",
          library: "away",
        })
      );
      const listing = yield* Effect.result(
        call(list, { album_id: home("a1"), library: "away" })
      );
      return [adding, listing].map((each) =>
        each._tag === "Failure" ? each.failure._tag : "Success"
      );
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, ["MixedLibraries", "MixedLibraries"]);
  assert.deepEqual(asked, []);
});

await test("a backend on another version of the contract, or on none, is never called", async () => {
  const none = await run(call(list, { library: "odd" }));
  const ahead = await run(call(list, { library: "later" }));
  const speaks = [none, ahead].map(({ result }) =>
    result._tag === "Failure" && result.failure._tag === "ContractMismatch"
      ? result.failure.speaks
      : result._tag
  );
  assert.deepEqual(speaks, [null, "photos-backend/2"]);
  assert.deepEqual(none.asked, []);
});

await test("a photo added through photos::add after a burst from elsewhere does not hide the burst", async () => {
  const { result } = await run(
    Effect.gen(function* hidden() {
      yield* poll;
      yield* Effect.forEach(
        Array.from({ length: 150 }, (_, n) => n),
        (n) =>
          call(memory.add, {
            file: { base64: "AAAA", content_type: "image/jpeg" },
            filename: `IMG_${n}.jpg`,
          })
      );
      yield* call(add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "mine.jpg",
      });
      return yield* poll;
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 150);
});

const addOne = call(add, {
  file: { base64: "AAAA", content_type: "image/jpeg" },
  filename: "IMG_0005.jpg",
});

await test("a change that ended in the engine with no answer is OutcomeUnknown, a read is LibraryUnavailable", async () => {
  const timedOut = await run(addOne, 0, {
    code: "TIMEOUT",
    functionId: "test-library::photos::add",
  });
  const crashed = await run(addOne, 0, {
    code: "something_new",
    functionId: "test-library::photos::add",
  });
  const read = await run(call(list, {}), 0, {
    code: "TIMEOUT",
    functionId: "test-library::photos::list",
  });
  const tags = [timedOut, crashed, read].map(({ result }) =>
    result._tag === "Failure" ? result.failure._tag : "Success"
  );
  assert.deepEqual(tags, [
    "OutcomeUnknown",
    "OutcomeUnknown",
    "LibraryUnavailable",
  ]);
});

await test("settings with a name that is not a library name are refused, not dropped", () => {
  const decode = Schema.decodeUnknownResult(settings.schema);
  const bad = decode({
    default: "family",
    libraries: { Family: { backend: "google-photos" } },
  });
  const good = decode({
    default: "family",
    libraries: { family: { backend: "google-photos" } },
  });
  assert.equal(bad._tag, "Failure");
  assert.equal(good._tag, "Success");
});

await test("deleting the newest photos does not make older ones look new", async () => {
  const { result } = await run(
    Effect.gen(function* deleted() {
      yield* Effect.forEach(
        Array.from({ length: 149 }, (_, n) => n),
        (n) =>
          call(memory.add, {
            file: { base64: "AAAA", content_type: "image/jpeg" },
            filename: `IMG_${n}.jpg`,
          })
      );
      yield* poll;
      // The person deletes the two newest in the library's own app.
      yield* Effect.sync(() => {
        current.delete("p150");
        current.delete("p149");
      });
      return yield* poll;
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 0);
});

await test("NotFound names the layer's id, as the caller sent it", async () => {
  const { result } = await run(call(get, { id: home("gone") }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotFound");
  assert.equal(result.failure.id, home("gone"));
});

await test("settings whose default is not one of the libraries are refused", () => {
  const decode = Schema.decodeUnknownResult(settings.schema);
  const missing = decode({
    libraries: { family: { backend: "google-photos" } },
  });
  assert.equal(missing._tag, "Failure");
});

await test("a library empty on its first look still has its first photo from elsewhere raised", async () => {
  const { result } = await run(
    Effect.gen(function* empty() {
      yield* Effect.sync(() => {
        current.clear();
      });
      const first = yield* poll;
      yield* call(memory.add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "IMG_0001.jpg",
      });
      const second = yield* poll;
      const third = yield* poll;
      return [first, second, third];
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [0, 1, 0]);
});

await test("a library name that is a property of every object is still unknown", async () => {
  const { asked, result } = await run(call(list, { library: "constructor" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "UnknownLibrary"
  );
  assert.deepEqual(asked, []);
});

await test("a library that empties after its first look still has its next photo raised", async () => {
  const { result } = await run(
    Effect.gen(function* emptied() {
      const first = yield* poll;
      yield* Effect.sync(() => {
        current.clear();
      });
      const second = yield* poll;
      // A new photo has an id the library never had.
      yield* Effect.sync(() => current.set("q9", photo("q9")));
      const third = yield* poll;
      return [first, second, third];
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [0, 0, 1]);
});

await test("a library emptied and restored does not raise its old photos as new", async () => {
  const { result } = await run(
    Effect.gen(function* restored() {
      const kept = new Map(current);
      const first = yield* poll;
      yield* Effect.sync(() => {
        current.clear();
      });
      const second = yield* poll;
      yield* Effect.sync(() => {
        for (const [id, each] of kept) {
          current.set(id, each);
        }
      });
      const third = yield* poll;
      return [first, second, third];
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [0, 0, 0]);
});

await test("a photo whose event could not be raised is raised on the next look", async () => {
  const { events, result } = await run(
    Effect.gen(function* failing() {
      yield* poll;
      yield* call(memory.add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "IMG_0010.jpg",
      });
      return [yield* poll, yield* poll, yield* poll];
    }),
    1,
    // The first raise does not go through.
    { code: "TIMEOUT", functionId: "photos::on-added", times: 1 }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [0, 1, 0]);
  await Effect.runPromise(
    waitFor("the raised event", () => raised(events).length === 1)
  );
});

await test("a photo whose event photos::add could not raise is raised on the watcher's next look", async () => {
  const { events, result } = await run(
    Effect.gen(function* addFails() {
      yield* poll;
      yield* call(add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "IMG_0011.jpg",
      });
      return [yield* poll, yield* poll];
    }),
    1,
    // The add's raise does not go through.
    { code: "TIMEOUT", functionId: "photos::on-added", times: 1 }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [1, 0]);
  await Effect.runPromise(
    waitFor("the watcher's event", () => raised(events).length === 1)
  );
});

await test("photos added while one was in the trash are raised when it is restored to the top", async () => {
  const { events, result } = await run(
    Effect.gen(function* restoredOnTop() {
      yield* poll;
      yield* call(memory.add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "IMG_0020.jpg",
      });
      const known = yield* poll;
      // p1 goes to the trash, two photos arrive, and p1 comes back newest.
      yield* Effect.sync(() => {
        const trashed = current.get("p1");
        current.delete("p1");
        current.set("n1", photo("n1"));
        current.set("n2", photo("n2"));
        if (trashed !== undefined) {
          current.set("p1", trashed);
        }
      });
      return [known, yield* poll, yield* poll];
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [1, 2, 0]);
  await Effect.runPromise(
    waitFor("three events", () => raised(events).length === 3)
  );
});

await test("a burst behind a photo restored to the top is read past the first page", async () => {
  const { result } = await run(
    Effect.gen(function* burstBehind() {
      yield* poll;
      yield* call(memory.add, {
        file: { base64: "AAAA", content_type: "image/jpeg" },
        filename: "IMG_0021.jpg",
      });
      yield* poll;
      yield* Effect.sync(() => {
        const trashed = current.get("p1");
        current.delete("p1");
        for (let n = 0; n < 150; n += 1) {
          current.set(`b${n}`, photo(`b${n}`));
        }
        if (trashed !== undefined) {
          current.set("p1", trashed);
        }
      });
      return yield* poll;
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 150);
});

await test("what the engine's codes mean: an unreadable answer, a call too large, unreadable rules", async () => {
  const cases = [
    ["invalid_output", "list"],
    ["invalid_output", "add"],
    ["payload_too_large", "list"],
    ["payload_too_large", "add"],
    ["rules_unavailable", "add"],
    ["function_not_found", "add"],
    ["denied", "add"],
    ["invalid_input", "add"],
  ] as const;
  const tags = await Promise.all(
    cases.map(async ([code, verb]) => {
      const failCall = { code, functionId: `test-library::photos::${verb}` };
      const { result } =
        verb === "add"
          ? await run(addOne, 0, failCall)
          : await run(call(list, {}), 0, failCall);
      return result._tag === "Failure" ? result.failure._tag : "Success";
    })
  );
  assert.deepEqual(tags, [
    // A read the layer cannot take as one of its failures is passed on with the engine's code.
    "BackendFailed",
    "OutcomeUnknown",
    "BackendFailed",
    "OutcomeUnknown",
    "LibraryUnavailable",
    // Codes that stop a change before it runs: nothing changed.
    "LibraryUnavailable",
    "LibraryRefused",
    "LibraryRefused",
  ]);
});

// Photos arriving in the library some other way: count of them, ids prefix0, prefix1, ...
const addMany = (count: number, prefix: string) =>
  Effect.sync(() => {
    for (let n = 0; n < count; n += 1) {
      current.set(`${prefix}${n}`, photo(`${prefix}${n}`));
    }
  });

await test("a photo restored to the top and pushed to a page's end does not stop the read early", async () => {
  const { result } = await run(
    Effect.gen(function* restoredAtEnd() {
      yield* addMany(120, "k");
      yield* poll;
      yield* poll;
      // 30 arrive, k50 is trashed and restored to the top, then 99 more push it to page 1's end.
      yield* addMany(30, "a");
      yield* Effect.sync(() => {
        const trashed = current.get("k50");
        current.delete("k50");
        if (trashed !== undefined) {
          current.set("k50", trashed);
        }
      });
      yield* addMany(99, "b");
      return yield* poll;
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 129);
});

await test("two photos restored together, in their old order, do not stop the read either", async () => {
  const { result } = await run(
    Effect.gen(function* restoredPair() {
      yield* addMany(120, "k");
      yield* poll;
      yield* poll;
      yield* addMany(1, "a");
      yield* Effect.sync(() => {
        for (const id of ["k59", "k60"]) {
          const trashed = current.get(id);
          current.delete(id);
          if (trashed !== undefined) {
            current.set(id, trashed);
          }
        }
      });
      yield* addMany(98, "b");
      return [yield* poll, yield* poll];
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [99, 0]);
});

await test("an id goes only to the library, backend and account that gave it out", async () => {
  const otherAccount = await run(
    call(get, { id: "home:test-library:work:p1" })
  );
  const otherBackend = await run(
    call(get, { id: "home:odd-library:personal:p1" })
  );
  const tags = [otherAccount, otherBackend].map(({ result }) =>
    result._tag === "Failure" ? result.failure._tag : "Success"
  );
  assert.deepEqual(tags, ["ForeignId", "ForeignId"]);
  assert.deepEqual(otherAccount.asked, []);
  // Photos of the album's library under another account cannot go into it either.
  const mixed = await run(
    call(addToAlbum, {
      album_id: home("a1"),
      photo_ids: ["home:test-library:work:p1"],
    })
  );
  assert.ok(
    mixed.result._tag === "Failure" && mixed.result.failure._tag === "ForeignId"
  );
});

await test("a list is read on by its cursor, which goes nowhere else", async () => {
  const { asked, result } = await run(
    Effect.gen(function* paged() {
      yield* addMany(2, "c");
      const first = yield* call(list, { limit: 2 });
      const cursor = first.next_cursor ?? "";
      const second = yield* call(list, { cursor, limit: 2 });
      const elsewhere = yield* Effect.result(
        call(list, { cursor, library: "odd" })
      );
      const albums = yield* Effect.result(call(listAlbums, { cursor }));
      const garbage = yield* Effect.result(call(list, { cursor: "not-one" }));
      return {
        elsewhere:
          elsewhere._tag === "Failure" ? elsewhere.failure._tag : "Success",
        first: first.photos.map((each) => each.id),
        garbage: garbage._tag === "Failure" ? garbage.failure._tag : "Success",
        other: albums._tag === "Failure" ? albums.failure._tag : "Success",
        second: second.photos.map((each) => each.id),
      };
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    elsewhere: "BadCursor",
    first: [home("c1"), home("c0")],
    garbage: "BadCursor",
    other: "BadCursor",
    second: [home("p1")],
  });
  // The backend got its own cursor back, never the layer's.
  assert.deepEqual(
    asked.filter(({ id }) => id === memory.list.id).map(({ input }) => input),
    [
      { account: "personal", limit: 2 },
      { account: "personal", cursor: "2", limit: 2 },
    ]
  );
});

await test("the libraries page too", async () => {
  const { result } = await run(
    Effect.gen(function* paged() {
      const first = yield* call(listLibraries, { limit: 3 });
      const second = yield* call(listLibraries, {
        cursor: first.next_cursor ?? "",
        limit: 3,
      });
      return [
        ...first.libraries.map((each) => each.name),
        "|",
        ...second.libraries.map((each) => each.name),
        String(second.next_cursor),
      ];
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [
    "away",
    "home",
    "later",
    "|",
    "odd",
    "null",
  ]);
});

await test("a backend's own failure code reaches the caller as it came", async () => {
  const { result } = await run(call(get, { id: home("quota") }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "BackendFailed"
  );
  assert.equal(result.failure.code, "quota_exceeded");
});

await test("the event names who added the photo from the engine, and carries ids only", async () => {
  const { announced, result } = await run(addOne);
  assert.ok(result._tag === "Success");
  await Effect.runPromise(
    waitFor("the add's event", () => announced.length === 1)
  );
  // Ids only: the event's contract names these six fields and nothing that shows a photo.
  assert.deepEqual(Object.keys(Added.fields).toSorted(), [
    "added_by",
    "at",
    "event_id",
    "library",
    "photo_id",
    "source",
  ]);
  const event = Schema.decodeUnknownSync(Added)(announced[0], {
    onExcessProperty: "error",
  });
  // A call from no invocation has no caller for the engine to name.
  assert.equal(event.added_by, null);
  assert.equal(event.source, "add");
  // A photo is added once: its event's id is the photo's.
  assert.equal(event.event_id, event.photo_id);
});

await test("the longest cursor the layer can give out is one it takes back", () => {
  const longest = cursorOf(
    "photos",
    {
      account: "a".repeat(32),
      functions: memory,
      name: "l".repeat(63),
      timeout: 1000,
      worker: "b".repeat(63),
    },
    // A backend's cursor at its limit, of the characters that grow most once wrapped.
    "~".repeat(2048),
    "x".repeat(512)
  );
  assert.ok(longest !== null && longest.length <= 4096, `${longest?.length}`);
});

await test("a cursor carrying something no backend gave is BadCursor, and nothing is asked", async () => {
  const forged = Buffer.from(
    JSON.stringify({
      account: "personal",
      backend: "test-library",
      library: "home",
      list: "photos",
      next: "not one",
    })
  ).toString("base64url");
  const { asked, result } = await run(call(list, { cursor: forged }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "BadCursor");
  assert.deepEqual(asked, []);
});

await test("a library answering short pages is read past ten of them", async () => {
  shortPages = 40;
  const { result } = await run(
    Effect.gen(function* short() {
      yield* addMany(120, "k");
      yield* poll;
      yield* addMany(500, "s");
      return yield* poll;
    }),
    1
  ).finally(() => {
    shortPages = Number.POSITIVE_INFINITY;
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success, 500);
});

// ── photos::on-added under the rule for events ──────────────────────────────────────────────

const lookHome = call(look, { library: "home" });
const timesOut = { code: "TIMEOUT", functionId: "photos::on-added" };
const refuses = (times: number) => ({
  code: "function_not_found",
  functionId: "photos::on-added",
  times,
});

/** What a look ended with, and how many it raised. */
const ended = (looked: {
  readonly code?: string;
  readonly raised: number;
}): [string, number] => [looked.code ?? "ok", looked.raised];

// What a test writes into iii's state as the record of the library `home`.
const homeKey = { key: "seen:home:test-library:personal", scope: "photos" };
const dueOf = (
  id: string,
  attempts: number,
  out: { readonly raised_at: string | null; readonly raising: number }
) => ({
  added_by: null,
  at: "2026-07-14T18:00:00.000Z",
  attempts,
  event_id: id,
  source: "library" as const,
  ...out,
});
const raisesOf = (announced: readonly unknown[], id: string) =>
  announced.filter(
    (each) =>
      Schema.decodeUnknownSync(Added)(each, { onExcessProperty: "error" })
        .event_id === id
  ).length;
const stoodIn = (code: string) =>
  Effect.fail(
    new CallFailed({
      code,
      functionId: "photos::on-added",
      message: `stand-in ${code}`,
    })
  );

await test("a raise the engine refuses never landed: it stays due past raiseAttempts until the engine takes it", async () => {
  const { announced, result } = await run(
    Effect.gen(function* refused() {
      yield* lookHome;
      yield* addMany(1, "n");
      const looks: [string, number][] = [];
      for (let n = 0; n < 6; n += 1) {
        looks.push(ended(yield* lookHome));
      }
      return looks;
    }),
    1,
    refuses(5)
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [
    ["raise_failed", 0],
    ["raise_failed", 0],
    ["raise_failed", 0],
    ["raise_failed", 0],
    ["raise_failed", 0],
    ["ok", 1],
  ]);
  assert.equal(announced.length, 6);
});

await test("a raise that times out counts: at raiseAttempts the event is given up once, by its event_id, for good", async () => {
  const { announced, result } = await run(
    Effect.gen(function* timedOut() {
      yield* lookHome;
      yield* addMany(1, "n");
      const looks: { code: string; given_up: readonly string[] }[] = [];
      for (let n = 0; n < 5; n += 1) {
        const looked = yield* lookHome;
        looks.push({ code: looked.code ?? "ok", given_up: looked.given_up });
      }
      return looks;
    }),
    1,
    timesOut
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [
    { code: "raise_failed", given_up: [] },
    { code: "raise_failed", given_up: [] },
    { code: "raise_failed", given_up: [] },
    { code: "gave_up", given_up: [home("n0")] },
    { code: "ok", given_up: [] },
  ]);
  // raiseAttempts is 3 in these tests.
  assert.equal(announced.length, 3);
});

await test("a look takes in only what maxDue has room for, oldest first; the newer wait above and are raised once it drains", async () => {
  const { announced, result } = await run(
    Effect.gen(function* full() {
      yield* lookHome;
      yield* addMany(3, "a");
      const looks = [yield* lookHome];
      yield* addMany(1, "b");
      for (let n = 0; n < 4; n += 1) {
        looks.push(yield* lookHome);
      }
      return looks;
    }),
    1,
    refuses(6),
    { maxDue: 2 }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.map(ended), [
    // a0 and a1 taken in; a2, then b0, wait above them while the list is full.
    ["due_full", 0],
    ["due_full", 0],
    ["due_full", 0],
    ["due_full", 2],
    ["ok", 2],
  ]);
  assert.ok(result.success.every((looked) => looked.due <= 2));
  assert.equal(raisesOf(announced, home("a2")), 1);
  assert.equal(raisesOf(announced, home("b0")), 1);
});

await test("a look that finds none of the photos it knew says it took a new starting point", async () => {
  const { result } = await run(
    Effect.gen(function* replaced() {
      const looks = [ended(yield* lookHome)];
      // Everything it knew is deleted and others are added: it cannot tell which are new.
      yield* Effect.sync(() => current.delete("p1"));
      yield* addMany(3, "r");
      looks.push(ended(yield* lookHome));
      yield* addMany(1, "s");
      looks.push(ended(yield* lookHome));
      return looks;
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [
    ["starting_point", 0],
    ["starting_point", 0],
    ["ok", 1],
  ]);
});

await test("a restart on the same state gives up once, at raiseAttempts raises in all", async () => {
  const state = memoryState();
  const photos = freshPhotos();
  const before = await run(
    Effect.gen(function* beforeRestart() {
      yield* lookHome;
      photos.set("r0", photo("r0"));
      return [ended(yield* lookHome), ended(yield* lookHome)];
    }),
    1,
    timesOut,
    { photos, state }
  );
  const after = await run(
    Effect.gen(function* afterRestart() {
      const looks: { code: string; given_up: readonly string[] }[] = [];
      for (let n = 0; n < 3; n += 1) {
        const looked = yield* lookHome;
        looks.push({ code: looked.code ?? "ok", given_up: looked.given_up });
      }
      return looks;
    }),
    1,
    timesOut,
    { photos, state }
  );
  assert.ok(after.result._tag === "Success");
  assert.deepEqual(after.result.success, [
    { code: "raise_failed", given_up: [] },
    { code: "gave_up", given_up: [home("r0")] },
    { code: "ok", given_up: [] },
  ]);
  assert.equal(before.announced.length + after.announced.length, 3);
});

await test("two copies on one state, looking at once, never raise one event past raiseAttempts", async () => {
  const state = memoryState();
  const photos = freshPhotos();
  await run(lookHome, 1, undefined, { photos, state });
  photos.set("c0", photo("c0"));
  const copies = await Promise.all(
    [0, 1].map(
      async () =>
        await run(
          Effect.gen(function* copy() {
            const givenUp: string[] = [];
            for (let n = 0; n < 4; n += 1) {
              givenUp.push(...(yield* lookHome).given_up);
            }
            return givenUp;
          }),
          1,
          timesOut,
          { photos, state }
        )
    )
  );
  const raises = copies.reduce((sum, each) => sum + each.announced.length, 0);
  assert.equal(raises, 3);
  const givenUp = copies.flatMap(({ result }) =>
    result._tag === "Success" ? result.success : []
  );
  assert.deepEqual(givenUp, [home("c0")]);
});

await test("a look never gives up an event while its last raise is out, which a refusal then gives back", async () => {
  const started = Deferred.makeUnsafe<true>();
  const release = Deferred.makeUnsafe<true>();
  let raises = 0;
  const { announced, result } = await run(
    Effect.gen(function* inFlight() {
      yield* lookHome;
      yield* addMany(1, "f");
      yield* lookHome;
      yield* lookHome;
      // The third raise, which reaches raiseAttempts, is out while another look runs.
      const third = yield* Effect.forkChild(lookHome);
      yield* Deferred.await(started);
      const during = yield* lookHome;
      yield* Deferred.succeed(release, true);
      yield* Fiber.join(third);
      const again = yield* lookHome;
      const last = yield* lookHome;
      return [during.given_up, again.given_up, last.given_up];
    }),
    1,
    undefined,
    {
      intercept: (made, proceed) => {
        if (made.functionId !== "photos::on-added") {
          return proceed;
        }
        raises += 1;
        return raises === 3
          ? Deferred.succeed(started, true).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(stoodIn("function_not_found"))
            )
          : stoodIn("TIMEOUT");
      },
    }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, [[], [], [home("f0")]]);
  // Two timed out, one was refused and gave its count back, one more timed out.
  assert.equal(announced.length, 4);
});

await test("a raise another copy counts between a read and the compare-and-set is kept, so the bound holds", async () => {
  const state = memoryState();
  let competed = false;
  const { announced, result } = await run(
    Effect.gen(function* competing() {
      yield* lookHome;
      yield* addMany(1, "w");
      const givenUp: (readonly string[])[] = [];
      for (let n = 0; n < 3; n += 1) {
        givenUp.push((yield* lookHome).given_up);
      }
      return givenUp;
    }),
    1,
    timesOut,
    {
      intercept: (made, proceed) =>
        Effect.suspend(() => {
          const stored = Option.getOrUndefined(
            Schema.decodeUnknownOption(Seen)(state(stateGet.id, homeKey)?.value)
          );
          const entry = stored?.due.find(
            (each) => each.event_id === home("w0")
          );
          if (
            !competed &&
            made.functionId === stateSwap.id &&
            stored !== undefined &&
            entry !== undefined
          ) {
            competed = true;
            // Another copy counts a raise of w0 first, which then times out.
            state(stateSet.id, {
              ...homeKey,
              value: Schema.encodeSync(Seen)({
                ...stored,
                due: stored.due.map((each) =>
                  each === entry
                    ? { ...each, attempts: each.attempts + 1 }
                    : each
                ),
              }),
            });
          }
          return proceed;
        }),
      state,
    }
  );
  assert.ok(result._tag === "Success");
  assert.ok(competed);
  // raiseAttempts is 3: the other copy's raise and two of this one's.
  assert.deepEqual(result.success, [[], [], [home("w0")]]);
  assert.equal(announced.length, 2);
});

await test("an add when the due list is full raises once without waiting there, and a look finds the photo once it drains", async () => {
  const { announced, events, result } = await run(
    Effect.gen(function* full() {
      yield* lookHome;
      yield* addMany(1, "a");
      const looks = [ended(yield* lookHome)];
      const added = yield* addOne;
      looks.push(ended(yield* lookHome), ended(yield* lookHome));
      return { id: added.id, looks };
    }),
    1,
    refuses(2),
    { maxDue: 1 }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.looks, [
    ["raise_failed", 0],
    ["due_full", 1],
    ["ok", 1],
  ]);
  assert.ok(
    events.some(
      (each) =>
        each.action === "photos::add" &&
        JSON.stringify(each).includes('"event":"due_full"')
    )
  );
  assert.equal(raisesOf(announced, result.success.id), 2);
});

await test("an add of a photo a look put on the due list first keeps the raises counted for it", async () => {
  const { announced, events, result } = await run(
    Effect.gen(function* listedFirst() {
      // A look listed p2, the photo the add is about to make, and raised it twice.
      yield* call(stateSet, {
        ...homeKey,
        value: {
          added: [],
          due: [dueOf(home("p2"), 2, { raised_at: null, raising: 0 })],
          empty: false,
          polled: [home("p1")],
        },
      });
      yield* addOne;
      return yield* lookHome;
    }),
    1,
    timesOut
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.given_up, [home("p2")]);
  assert.equal(announced.length, 1);
  assert.ok(
    events.some(
      (each) =>
        each.action === "photos::add" &&
        JSON.stringify(each).includes('"event":"due"')
    )
  );
});

await test("a raise still out is waited for, unless the copy that sent it stopped long ago", async () => {
  const { announced, result } = await run(
    Effect.gen(function* stopped() {
      const now = new Date(yield* Clock.currentTimeMillis).toISOString();
      yield* call(stateSet, {
        ...homeKey,
        value: {
          added: [],
          due: [
            dueOf(home("s0"), 3, {
              raised_at: "2026-01-01T00:00:00.000Z",
              raising: 1,
            }),
            dueOf(home("s1"), 3, { raised_at: now, raising: 1 }),
          ],
          empty: false,
          polled: [home("p1")],
        },
      });
      return yield* lookHome;
    }),
    1
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    code: "gave_up",
    due: 1,
    given_up: [home("s0")],
    raised: 0,
  });
  assert.equal(announced.length, 0);
});

/**
 * From the `nth` compare-and-set a run sends (from 1) on, each times out without writing, as a
 * state worker that stopped taking writes; 0 fails none. Counts every one sent.
 */
const swapsStopAt = (nth: number) => {
  let swaps = 0;
  return {
    count: () => swaps,
    intercept: (
      made: { readonly functionId: string },
      proceed: Effect.Effect<unknown, CallFailed>
    ) => {
      if (made.functionId !== stateSwap.id) {
        return proceed;
      }
      swaps += 1;
      return nth > 0 && swaps >= nth
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "stand-in TIMEOUT",
            })
          )
        : proceed;
    },
  };
};

await test("a look whose record cannot be written says record_failed, and what it raised stays due", async () => {
  // The look's compare-and-sets: its own (1), the batch's count (2), the batch's end (3).
  const state = memoryState();
  const photos = freshPhotos();
  await run(lookHome, 1, undefined, { photos, state });
  photos.set("x0", photo("x0"));
  photos.set("x1", photo("x1"));
  const failing = swapsStopAt(3);
  const { result } = await run(lookHome, 1, undefined, {
    intercept: failing.intercept,
    photos,
    state,
  });
  const after = await run(lookHome, 1, undefined, { photos, state });
  assert.ok(result._tag === "Success");
  assert.deepEqual(ended(result.success), ["record_failed", 0]);
  assert.ok(after.result._tag === "Success");
  // Raised again, as they may not have landed: an observer deduplicates on event_id.
  assert.deepEqual(ended(after.result.success), ["ok", 2]);
});

await test("a batch whose count was written but whose answer was lost still sends what it counted", async () => {
  // The look's compare-and-sets: its own (1), the batch's count (2), which lands, its answer lost.
  let swaps = 0;
  const state = memoryState();
  const photos = freshPhotos();
  await run(lookHome, 1, undefined, { photos, state });
  photos.set("k0", photo("k0"));
  const { announced, result } = await run(lookHome, 1, undefined, {
    intercept: (made, proceed) => {
      if (made.functionId !== stateSwap.id) {
        return proceed;
      }
      swaps += 1;
      return swaps === 2
        ? proceed.pipe(
            Effect.andThen(
              Effect.fail(
                new CallFailed({
                  code: "TIMEOUT",
                  functionId: made.functionId,
                  message: "stand-in TIMEOUT after the write",
                })
              )
            )
          )
        : proceed;
    },
    photos,
    state,
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(ended(result.success), ["ok", 1]);
  assert.equal(raisesOf(announced, home("k0")), 1);
});

await test("a look whose state stops answering reads says record_failed instead of failing, and its events stay due", async () => {
  // The look's reads of its record: its own (1), its compare-and-set's (2), the batch count's (3),
  // from which on the state worker answers none.
  let reads = 0;
  const state = memoryState();
  const photos = freshPhotos();
  await run(lookHome, 1, undefined, { photos, state });
  photos.set("g0", photo("g0"));
  const { result } = await run(lookHome, 1, undefined, {
    intercept: (made, proceed) => {
      if (made.functionId !== stateGet.id) {
        return proceed;
      }
      reads += 1;
      return reads >= 3
        ? Effect.fail(
            new CallFailed({
              code: "TIMEOUT",
              functionId: made.functionId,
              message: "stand-in TIMEOUT",
            })
          )
        : proceed;
    },
    photos,
    state,
  });
  const after = await run(lookHome, 1, undefined, { photos, state });
  assert.ok(result._tag === "Success");
  assert.deepEqual(ended(result.success), ["record_failed", 0]);
  assert.ok(after.result._tag === "Success");
  assert.deepEqual(ended(after.result.success), ["ok", 1]);
});

await test("due events go out in batches: a look raising 30 writes its record five times", async () => {
  const swaps = swapsStopAt(0);
  const { announced, result } = await run(
    Effect.gen(function* many() {
      yield* lookHome;
      yield* addMany(30, "m");
      return yield* lookHome;
    }),
    1,
    undefined,
    { intercept: swaps.intercept }
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(ended(result.success), ["ok", 30]);
  assert.equal(announced.length, 30);
  // The first look's (1), then this look's own (1) and two batches' count and end (4).
  assert.equal(swaps.count(), 6);
});

await test("an add whose raise could not be counted is due, as it is on the list, and a look raises it", async () => {
  // The add's compare-and-sets: putting it on the list (1), counting its raise (2), from which on
  // the state worker takes no writes; the look runs once it does again.
  const state = memoryState();
  const photos = freshPhotos();
  const added = await run(addOne, 1, undefined, {
    intercept: swapsStopAt(2).intercept,
    photos,
    state,
  });
  const looked = await run(lookHome, 1, undefined, { photos, state });
  assert.ok(added.result._tag === "Success");
  assert.ok(
    added.events.some(
      (each) =>
        each.action === "photos::add" &&
        JSON.stringify(each).includes('"event":"due"')
    )
  );
  assert.equal(raisesOf(added.announced, added.result.success.id), 0);
  assert.equal(raisesOf(looked.announced, added.result.success.id), 1);
});

/** Around a run's calls: its first compare-and-set lands and its answer is lost. */
const landsThenLost = () => {
  let swaps = 0;
  return (
    made: { readonly functionId: string },
    proceed: Effect.Effect<unknown, CallFailed>
  ) => {
    if (made.functionId !== stateSwap.id) {
      return proceed;
    }
    swaps += 1;
    return swaps === 1
      ? proceed.pipe(
          Effect.andThen(
            Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId: made.functionId,
                message: "stand-in TIMEOUT after the write",
              })
            )
          )
        )
      : proceed;
  };
};

await test("a write whose answer was lost but which landed counts as written: a give-up is reported, an add's put is counted", async () => {
  const state = memoryState();
  const photos = freshPhotos();
  const given = await run(
    Effect.gen(function* spent() {
      yield* call(stateSet, {
        ...homeKey,
        value: {
          added: [],
          due: [dueOf(home("s0"), 3, { raised_at: null, raising: 0 })],
          empty: false,
          polled: [home("p1")],
        },
      });
      return yield* lookHome;
    }),
    1,
    undefined,
    { intercept: landsThenLost(), photos, state }
  );
  assert.ok(given.result._tag === "Success");
  assert.deepEqual(given.result.success.given_up, [home("s0")]);
  const added = await run(addOne, 1, timesOut, {
    intercept: landsThenLost(),
    photos,
    state,
  });
  assert.ok(added.result._tag === "Success");
  // Put on the list and raised as a due event, so counted: due, not record_failed.
  assert.ok(
    added.events.some(
      (each) =>
        each.action === "photos::add" &&
        JSON.stringify(each).includes('"event":"due"')
    )
  );
});

await test("an add whose raise fails before any look ends up due, and the first look raises it", async () => {
  const { announced, result } = await run(
    Effect.gen(function* addFirst() {
      const added = yield* addOne;
      const looked = yield* lookHome;
      return { id: added.id, looked: ended(looked) };
    }),
    1,
    { ...timesOut, times: 1 }
  );
  assert.ok(result._tag === "Success");
  // The first look records what is there, and raises what was due.
  assert.deepEqual(result.success.looked, ["starting_point", 1]);
  const raisedOf = announced.map((each) =>
    Schema.decodeUnknownSync(Added)(each, { onExcessProperty: "error" })
  );
  assert.deepEqual(
    raisedOf.map((each) => [each.event_id, each.source]),
    [
      [result.success.id, "add"],
      [result.success.id, "add"],
    ]
  );
});

await test("what the backend contract does not carry refuses with its route, asking no library and no approval", async () => {
  const photoId = home("p1");
  const albumId = home("a1");
  const { asked, result } = await run(
    Effect.all(
      [
        call(getOriginal, { id: photoId }),
        call(listFavourites, {}),
        call(searchPlaces, { place: "a harbour" }),
        call(listPeople, {}),
        call(listMemories, {}),
        call(trash, { photo_ids: [photoId] }),
        call(deleteForGood, { photo_ids: [photoId] }),
        call(emptyTrash, {}),
        call(update, { favourite: true, id: photoId }),
        call(edit, { id: photoId, rotate: 90 }),
        call(renameAlbum, { album_id: albumId, title: "Harbour" }),
        call(deleteAlbum, { album_id: albumId }),
        call(joinSharedAlbum, { link: "https://photos.example.com/share/1" }),
        call(leaveSharedAlbum, { album_id: albumId }),
        call(share, { album_id: albumId, with: ["someone@example.com"] }),
        call(setPartnerSharing, { partner: "someone@example.com" }),
      ].map((each) =>
        Effect.flip(each).pipe(
          Effect.map((failure) =>
            failure._tag === "NotOffered" ? failure.why : failure._tag
          )
        )
      )
    )
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success,
    Array.from({ length: 16 }, () => "not_in_contract")
  );
  // Nothing reached a library. approval-gate is not served here, so a call asking it would have
  // failed otherwise than NotOffered: sharing refused before it asked.
  assert.deepEqual(asked, []);
});
