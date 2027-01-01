// The layer on a test worker with an in-memory library behind it, served under the backend
// contract as any library worker would serve it: routing, ids, the account a library is given,
// failures passed on, and the event an add raises. No engine, no Google.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import { backend } from "../src/backend.ts";
import {
  add,
  Added,
  get,
  getOriginal,
  list,
  listAlbums,
  listLibraries,
  search,
  view,
} from "../src/contracts.ts";
import {
  addLive,
  createAlbumLive,
  getLive,
  getOriginalLive,
  listAlbumsLive,
  listLibrariesLive,
  listLive,
  onAddedLive,
  searchLive,
  viewLive,
} from "../src/handlers.ts";
import { cursorOf } from "../src/ids.ts";
import { settings } from "../src/settings.ts";
import { BackendFailed, NotFound, NotOffered } from "../src/shapes.ts";
import type { BackendPhoto } from "../src/shapes.ts";
import { forgetVersions, functionsInfo } from "../src/versions.ts";
import { CARRIED, madeJpeg, pictureOf } from "./testing.ts";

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

/** The layer's ids of the in-memory library. */
const home = (own: string) => `home:test-library:personal:${own}`;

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

/** Words a library could put behind a picture's base64. */
const WORDS = "=place: home";

// What the in-memory library shows of a photo, where a test says so.
const pictures = new Map<string, Buffer>([
  ...Object.entries(CARRIED).map(
    ([what, more]) => [what, madeJpeg({ more })] as const
  ),
  ["large", madeJpeg({ width: 1025 })],
]);

// The photos of the in-memory library of the test running now, to change it from outside.
let current = new Map<string, BackendPhoto>();

// An in-memory library under the contract: what it was asked, and what it holds (one photo, p1).
const library = () => {
  const photos = new Map<string, BackendPhoto>([["p1", photo("p1")]]);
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
        return made;
      })
    ),
    implement(memory.version, () =>
      Effect.succeed({ contract: "photos-backend" as const, version: 2 })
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
    implement(memory.view, (input) =>
      Effect.sync(() => {
        note(memory.view.id, input);
        const answer = pictureOf(pictures.get(input.id) ?? madeJpeg());
        const [block] = answer.content;
        // Decoding skips what is no base64, so the bytes are the same with these words.
        return input.id === "worded"
          ? { content: [{ ...block, data: `${block.data}${WORDS}` }] as const }
          : answer;
      })
    ),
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
        const to = from + (input.limit ?? 25);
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
        return { count: input.photos.length };
      })
    ),
    implement(memory.removeFromAlbum, (input) =>
      Effect.sync(() => {
        note(memory.removeFromAlbum.id, input);
        return { count: input.photos.length };
      })
    )
  );
  return { asked, served };
};

type Settings = Layer.Success<typeof configured>;

const configured = settings.of({
  callSeconds: 10,
  default: "home",
  libraries: {
    away: { backend: "absent-library" },
    home: { account: "personal", backend: "test-library" },
    later: { backend: "next-library" },
    odd: { backend: "odd-library" },
  },
});

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker | Settings>,
  /** Every call of this function ends in the engine with this code. */
  failCall?: { readonly functionId: string; readonly code: string }
) => {
  forgetVersions();
  const announced: unknown[] = [];
  const { asked, served } = library();
  const events: WideEvent[] = [];
  const options: TestLayerOptions = {
    // One call made to end in the engine with a code, as a stopped or slow backend would.
    intercept: (made, proceed) => {
      if (made.functionId === "photos::on-added") {
        announced.push(made.payload);
      }
      if (failCall?.functionId !== made.functionId) {
        return proceed;
      }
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
    // A library a version ahead: it says photos-backend/3.
    serve(
      implement(next.version, () =>
        Effect.succeed({ contract: "photos-backend" as const, version: 3 })
      )
    ),
    // The engine's description of functions, as it answers: one it does not know is an entry
    // with `error: "not_found"`.
    serve(
      implement(functionsInfo, ({ function_ids }) =>
        Effect.succeed({
          functions: function_ids.map((function_id) =>
            function_id.startsWith("absent-library")
              ? { error: "not_found", function_id }
              : { function_id }
          ),
        })
      )
    ),
    serve(
      addLive,
      getLive,
      getOriginalLive,
      listLive,
      searchLive,
      listAlbumsLive,
      createAlbumLive,
      listLibrariesLive,
      onAddedLive,
      viewLive
    ).pipe(Layer.provide(configured))
  ).pipe(Layer.provideMerge(testLayer(options)));
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(configured.pipe(Layer.provideMerge(layer)))
    )
  );
  return { announced, asked, events, result };
};

test("listing goes to the default library with its account, and answers ids that lead back", async () => {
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

test("an id goes back to its own library with the library's own id", async () => {
  const { asked, result } = await run(call(get, { id: home("p1") }));
  assert.deepEqual(asked[0], {
    id: "test-library::photos::get",
    input: { account: "personal", id: "p1" },
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.filename, "p1.jpg");
});

test("a photo is shown by its own library, as one picture, and no mark opens it to agents", async () => {
  const { asked, events, result } = await run(call(view, { id: home("p1") }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, pictureOf(madeJpeg()));
  assert.deepEqual(asked, [
    {
      id: "test-library::photos::view",
      input: { account: "personal", id: "p1" },
    },
  ]);
  const [{ data }] = result.success.content;
  assert.ok(!JSON.stringify(events).includes(data), "the picture is logged");
  for (const spec of [view, memory.view]) {
    assert.ok(spec.byNameOnly !== undefined, spec.id);
    assert.equal(spec.readOnly, undefined, spec.id);
  }
});

// Prevents: a library that hands on a photo's own file, with the place it was taken.
test.for([...Object.keys(CARRIED), "large"])(
  "a library's answer that is not one small, plain picture goes no further: %s",
  async (own) => {
    const { result } = await run(call(view, { id: home(own) }));
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof BackendFailed);
    assert.equal(result.failure.code, "not_a_plain_picture");
  }
);

// Prevents: text reaching the model beside the picture that was looked at.
test("words a library puts behind a picture's base64 go no further, the picture does", async () => {
  const plain = madeJpeg();
  assert.deepEqual(
    Buffer.from(`${plain.toString("base64")}${WORDS}`, "base64"),
    plain
  );
  const { result } = await run(call(view, { id: home("worded") }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, pictureOf(plain));
});

test("looking changes nothing, so a look without an answer can be tried again", async () => {
  const { result } = await run(call(view, { id: home("p1") }), {
    code: "TIMEOUT",
    functionId: memory.view.id,
  });
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "LibraryUnavailable");
});

test("an album's photos are listed in the album's library", async () => {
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

test("adding a photo answers it in the layer's ids and raises photos::on-added", async () => {
  const { asked, events, result } = await run(
    call(add, {
      file: { bucket: "media", key: "uploads/IMG_0002.jpg" },
      filename: "IMG_0002.jpg",
      taken_at: "2026-07-15T09:00:00Z",
    })
  );
  assert.deepEqual(asked[0], {
    id: "test-library::photos::add",
    input: {
      account: "personal",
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

test("what a library cannot do reaches the caller as it said it, with the route", async () => {
  const { result } = await run(call(search, { text: "dog on the beach" }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotOffered");
  assert.equal(result.failure.route, "the library's own pages");
});

test("a library missing from the settings is named, and nothing is asked", async () => {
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

test("a library whose worker is not running is unavailable, not empty", async () => {
  const { result } = await run(call(listAlbums, { library: "away" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "LibraryUnavailable"
  );
  assert.match(result.failure.reason, /absent-library is not running/u);
});

test("the libraries come from the settings, with the default", async () => {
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

test("an id that is not an id never reaches a library", async () => {
  const { asked, result } = await run(call(get, { id: home("../albums") }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(asked, []);
});

test("an album of one library and another library named is MixedLibraries", async () => {
  const { asked, result } = await run(
    call(list, { album_id: home("a1"), library: "away" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "MixedLibraries"
  );
  assert.deepEqual(asked, []);
});

test("a backend on another version of the contract, or on none, is never called", async () => {
  const none = await run(call(list, { library: "odd" }));
  const ahead = await run(call(list, { library: "later" }));
  const speaks = [none, ahead].map(({ result }) =>
    result._tag === "Failure" && result.failure._tag === "ContractMismatch"
      ? result.failure.speaks
      : result._tag
  );
  assert.deepEqual(speaks, [null, "photos-backend/3"]);
  assert.deepEqual(none.asked, []);
});

const addOne = call(add, {
  file: { base64: "AAAA", content_type: "image/jpeg" },
  filename: "IMG_0005.jpg",
});

test("a change that ended in the engine with no answer is OutcomeUnknown, a read is LibraryUnavailable", async () => {
  const timedOut = await run(addOne, {
    code: "TIMEOUT",
    functionId: "test-library::photos::add",
  });
  const crashed = await run(addOne, {
    code: "something_new",
    functionId: "test-library::photos::add",
  });
  const read = await run(call(list, {}), {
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
  // An add that may not have landed raises nothing.
  assert.deepEqual(timedOut.announced, []);
  assert.deepEqual(crashed.announced, []);
});

test("settings with a name that is not a library name are refused, not dropped", () => {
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

test("NotFound names the layer's id, as the caller sent it", async () => {
  const { result } = await run(call(get, { id: home("gone") }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotFound");
  assert.equal(result.failure.id, home("gone"));
});

test("settings whose default is not one of the libraries are refused", () => {
  const decode = Schema.decodeUnknownResult(settings.schema);
  const missing = decode({
    libraries: { family: { backend: "google-photos" } },
  });
  assert.equal(missing._tag, "Failure");
});

test("a library name that is a property of every object is still unknown", async () => {
  const { asked, result } = await run(call(list, { library: "constructor" }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "UnknownLibrary"
  );
  assert.deepEqual(asked, []);
});

test("what the engine's codes mean: an unreadable answer, a call too large, unreadable rules", async () => {
  const cases = [
    ["invalid_output", "list"],
    ["invalid_output", "add"],
    ["payload_too_large", "list"],
    ["payload_too_large", "add"],
    ["rules_unavailable", "add"],
    ["caller_unanswered", "add"],
    ["caller_unanswered", "list"],
    ["function_not_found", "add"],
    ["denied", "add"],
    ["invalid_input", "add"],
  ] as const;
  const tags = await Promise.all(
    cases.map(async ([code, verb]) => {
      const failCall = { code, functionId: `test-library::photos::${verb}` };
      const { result } =
        verb === "add"
          ? await run(addOne, failCall)
          : await run(call(list, {}), failCall);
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
    "LibraryUnavailable",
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

test("an id goes only to the library, backend and account that gave it out", async () => {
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
});

test("a list is read on by its cursor, which goes nowhere else", async () => {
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

test("the libraries page too", async () => {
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

test("a backend's own failure code reaches the caller as it came", async () => {
  const { result } = await run(call(get, { id: home("quota") }));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "BackendFailed"
  );
  assert.equal(result.failure.code, "quota_exceeded");
});

test("the event names who added the photo from the engine, and carries ids only", async () => {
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

test("an add whose event the engine does not take still answers the photo, says so, and raises it once", async () => {
  const { announced, events, result } = await run(addOne, {
    code: "TIMEOUT",
    functionId: "photos::on-added",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, home("p2"));
  assert.equal(announced.length, 1);
  const added = events.find((each) => each.action === "photos::add");
  assert.deepEqual(added?.not_raised, { "photos::on-added": "TIMEOUT" });
});

test("the longest cursor the layer can give out is one it takes back", () => {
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

test("a cursor carrying something no backend gave is BadCursor, and nothing is asked", async () => {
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

test("an original refuses with the library's own function, asking no library", async () => {
  const { asked, result } = await run(call(getOriginal, { id: home("p1") }));
  assert.ok(result._tag === "Failure" && result.failure._tag === "NotOffered");
  assert.equal(result.failure.why, "not_in_contract");
  assert.match(result.failure.route, /google-photos::media::download/u);
  assert.deepEqual(asked, []);
});
