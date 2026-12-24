// Putting photos into an album and taking them out: only on the person's approval of exactly that
// call, whose line says what it does.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import { backend } from "../src/backend.ts";
import {
  add,
  addToAlbum,
  describeAddToAlbum,
  describeRemoveFromAlbum,
  removeFromAlbum,
} from "../src/contracts.ts";
import { addLive } from "../src/handlers.ts";
import { membersLive } from "../src/members.ts";
import { settings } from "../src/settings.ts";
import { NotAsApproved } from "../src/shapes.ts";

const garden = backend("garden-library");
const SESSION = "s_1";
const id = (own: string, account = "personal") =>
  `home:garden-library:${account}:${own}`;
const change = {
  album_id: id("a1"),
  album_title: "Garden",
  photos: [
    { filename: "tulip.jpg", id: id("p1") },
    { filename: "rose.jpg", id: id("p2") },
  ],
};

/** An agent's call, on a layer whose library finds "p9" renamed; the person allows it unless told. */
const asked = async <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  allowed = true
) => {
  const gate = new GateStandIn();
  if (allowed) {
    gate.allow(spec, input, SESSION);
  }
  const events: WideEvent[] = [];
  const library: unknown[] = [];
  const changed =
    (verb: string) => (made: typeof garden.addToAlbum.input.Type) => {
      library.push({ verb, ...made });
      return made.photos.some((photo) => photo.id === "p9")
        ? Effect.fail(new NotAsApproved({ id: "p9", what: "photo" }))
        : Effect.succeed({ count: made.photos.length });
    };
  const worker = serve(
    ...membersLive,
    addLive,
    gate.consume,
    implement(garden.version, () =>
      Effect.succeed({ contract: "photos-backend" as const, version: 2 })
    ),
    implement(garden.addToAlbum, changed("add")),
    implement(garden.removeFromAlbum, changed("remove"))
  ).pipe(
    Layer.provide(
      settings.of({
        callSeconds: 10,
        default: "home",
        libraries: { home: { account: "personal", backend: "garden-library" } },
        maxDue: 1000,
        raiseAttempts: 3,
        watchSeconds: 0,
      })
    ),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "harness" },
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(
      call(spec, input, { metadata: { __harness_session: SESSION } })
    ).pipe(Effect.provide(worker))
  );
  return { events, library, result };
};

for (const [spec, verb] of [
  [addToAlbum, "add"],
  [removeFromAlbum, "remove"],
] as const) {
  test(`${spec.id} runs on the person's approval of exactly that call, and hands the library what they read`, async () => {
    const { events, library, result } = await asked(spec, change);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, { count: 2 });
    assert.deepEqual(library, [
      {
        account: "personal",
        album_id: "a1",
        album_title: "Garden",
        photos: [
          { filename: "tulip.jpg", id: "p1" },
          { filename: "rose.jpg", id: "p2" },
        ],
        verb,
      },
    ]);
    assert.doesNotMatch(JSON.stringify(events), /Garden|tulip|rose/u);
    const unasked = await asked(spec, change, false);
    assert.ok(
      unasked.result._tag === "Failure" &&
        unasked.result.failure._tag === "NeedsPersonApproval"
    );
    assert.deepEqual(unasked.library, []);
  });
}

test("what the library finds renamed is named by the layer's id", async () => {
  const { result } = await asked(addToAlbum, {
    ...change,
    photos: [{ filename: "old.jpg", id: id("p9") }],
  });
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "NotAsApproved"
  );
  assert.equal(result.failure.id, id("p9"));
});

test("a photo of another library or account, one twice, or a field it does not take is refused before anyone is asked", () => {
  const isInput = Schema.is(addToAlbum.input);
  assert.ok(isInput(change));
  const [tulip] = change.photos;
  for (const photos of [
    [{ filename: "x.jpg", id: id("p3", "work") }],
    [{ filename: "x.jpg", id: "away:garden-library:personal:p3" }],
    [tulip, tulip],
  ]) {
    assert.ok(!isInput({ ...change, photos }), JSON.stringify(photos));
  }
  assert.throws(
    () =>
      Schema.decodeUnknownSync(addToAlbum.input)({
        ...change,
        photo_ids: ["p1"],
      }),
    /takes no field photo_ids/u
  );
});

/** The line the person reads, for the call's plain JSON. */
const lineOf = async (
  describe: typeof describeAddToAlbum,
  input: typeof addToAlbum.input.Type
) => {
  const { result } = await asked(describe, { arguments: input }, false);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(result.success.summary.length <= 256);
  return result.success.summary;
};

test("the line says what goes where, field by field", async () => {
  assert.equal(
    await lineOf(describeAddToAlbum, change),
    'Put 2 photos ("tulip.jpg", "rose.jpg") into the album "Garden" in your library "home" ("garden-library"). Whoever the album is shared with sees them. As account "personal" (a1)'
  );
  assert.equal(
    await lineOf(describeRemoveFromAlbum, change),
    'Take 2 photos ("tulip.jpg", "rose.jpg") out of the album "Garden" in your library "home" ("garden-library"); they stay in the library. Whoever the album is shared with loses them. As account "personal" (a1)'
  );
  const [tulip] = change.photos;
  assert.ok(tulip !== undefined);
  const problems = await Promise.all(
    (
      [
        [addToAlbum, describeAddToAlbum],
        [removeFromAlbum, describeRemoveFromAlbum],
      ] as const
    ).map(
      async ([contract, describe]) =>
        await unshownFields({
          contract,
          crowd: { album_title: "Garden ".repeat(60) },
          held: {
            // Its library, backend and account are in the line, as the samples show; every photo
            // has to have the same, so they change together.
            album_id: "the album's title, which has to be that album's",
            "photos[].id":
              "the file name beside it, which has to be that photo's",
          },
          lineOf: async (input) => await lineOf(describe, input),
          plain: change,
          samples: [
            { album_title: "Harbour" },
            { photos: [tulip] },
            {
              photos: [tulip, { filename: "lily.jpg", id: id("p2") }],
            },
            ...[
              "home:garden-library:work:",
              "home:harbour-library:personal:",
              "away:garden-library:personal:",
            ].map((home) => ({
              album_id: `${home}a1`,
              photos: [{ filename: "tulip.jpg", id: `${home}p1` }],
            })),
          ],
        })
    )
  );
  assert.deepEqual(problems, [[], []]);
});

test("a line names as many photos as it takes, each whole, and says how many more there are", async () => {
  const photos = Array.from({ length: 50 }, (_, index) => ({
    filename: `IMG_${index}_${"x".repeat(30)}.jpg`,
    id: id(`p${index + 10}`),
  }));
  assert.match(
    await lineOf(describeAddToAlbum, { ...change, photos }),
    /^Put 50 photos \("IMG_0_x{30}\.jpg"(?:, "IMG_\d_x{30}\.jpg")* and \d+ more\) into the album "Garden"/u
  );
});

test("one photo of an ordinary name fits whatever the album is called: the title is cut where it has to be", async () => {
  const home = "google-photos:google-photos:personal:";
  const said = await Promise.all(
    [6, 45, 53, 60, 61, 200].flatMap((length) => {
      const title = "T".repeat(length);
      const input = {
        album_id: `${home}a1`,
        album_title: title,
        photos: [
          { filename: "PXL_20261224_201530123.MP.jpg", id: `${home}p1` },
        ],
      };
      return [describeAddToAlbum, describeRemoveFromAlbum].map(
        async (describe) => ({ line: await lineOf(describe, input), title })
      );
    })
  );
  for (const { line, title } of said) {
    assert.match(
      line,
      /^(?:Put|Take) 1 photo \("PXL_\d+_\d+\.MP\.jpg"\) .* the album "T+…?" in your library "google-photos"/u
    );
    // Cut only where the line is as good as full.
    assert.ok(line.includes(`"${title}"`) || line.length > 240, line);
  }
  assert.match(said[0]?.line ?? "", /"TTTTTT"/u);
  assert.match(said.at(-1)?.line ?? "", /"T+…"/u);
});

test("photos::add names no album: one is refused", () => {
  assert.throws(
    () =>
      Schema.decodeUnknownSync(add.input)({
        album_id: id("a1"),
        file: { bucket: "media", key: "x.jpg" },
        filename: "x.jpg",
      }),
    /it takes no field album_id/u
  );
});
