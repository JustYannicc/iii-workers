// The changes to this app's own albums and items: each runs only on the person's approval of
// exactly that call, since Google does not say whether an album is shared.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  addAlbumItems,
  addEnrichment,
  describeAddAlbumItems,
  describeAddEnrichment,
  describeRemoveAlbumItems,
  describeUpdateAlbum,
  describeUpdateLibraryItem,
  NotAsApproved,
  removeAlbumItems,
  updateAlbum,
  updateLibraryItem,
} from "../src/contracts.ts";
import { functions as served } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const gate = new GateStandIn();
const SESSION = "s_1";
const functions = Layer.merge(served, serve(gate.consume)).pipe(
  Layer.provide(
    settings.of({
      batchConcurrency: 1,
      exportBucket: "photos",
      exportEntryMaxMegabytes: 200,
    })
  )
);

/** Google with the album "Garden" and items named after their ids. */
const answer = ({ method, path }: Sent) => {
  if (path.endsWith(":addEnrichment")) {
    return { body: { enrichmentItem: { id: "enrichment-1" } }, status: 200 };
  }
  if (method === "POST") {
    return { body: {}, status: 200 };
  }
  const id = path.slice(path.lastIndexOf("/") + 1);
  return {
    body: path.startsWith("/v1/albums/")
      ? { id, title: "Garden" }
      : { description: "Tomatoes", filename: `${id}.jpg`, id },
    status: 200,
  };
};

const asked = async <I, O, E>(
  spec: FunctionSpec<I, O, E>,
  input: I,
  allowed = true
) => {
  const { run, sent } = withConnect(functions, answer, {
    caller: { worker: "harness" },
  });
  if (allowed) {
    gate.allow(spec, input, SESSION);
  }
  const result = await run(
    call(spec, input, { metadata: { __harness_session: SESSION } })
  );
  return {
    changes: sent.filter(({ method }) => method !== "GET"),
    result,
    sent,
  };
};

const album = { account: "personal", album_title: "Garden", id: "album-1" };
const one = { filename: "item-1.jpg", id: "item-1" };
const two = { filename: "item-2.jpg", id: "item-2" };
const describing = {
  account: "personal",
  description: "Tomatoes in July",
  description_now: "Tomatoes",
  ...one,
};
const text = (words: string) => ({ kind: "text" as const, text: words });

test("changing an album names only what was given in the update mask", async () => {
  const { changes } = await asked(updateAlbum, {
    ...album,
    title: "Garden 2026",
  });
  assert.deepEqual(changes, [
    {
      account: "personal",
      body: { title: "Garden 2026" },
      method: "PATCH",
      path: "/v1/albums/album-1",
      query: { updateMask: "title" },
      service: "google-photos-library",
    },
  ]);
  const cover = await asked(updateAlbum, { ...album, cover: one });
  assert.deepEqual(cover.changes[0]?.body, { coverPhotoMediaItemId: "item-1" });
  const nothing = await asked(updateAlbum, album, false);
  assert.equal(nothing.result._tag, "Failure");
  assert.deepEqual(nothing.sent, []);
});

test("a map enrichment after an item is sent as Google's journey, with a place without coordinates by name only", async () => {
  const { changes, result } = await asked(addEnrichment, {
    ...album,
    after_item: one,
    enrichment: {
      from: { latitude: 38.72, longitude: -9.14, name: "Lisbon" },
      kind: "map",
      to: { name: "Porto" },
    },
  });
  assert.equal(changes[0]?.path, "/v1/albums/album-1:addEnrichment");
  assert.deepEqual(changes[0]?.body, {
    albumPosition: {
      position: "AFTER_MEDIA_ITEM",
      relativeMediaItemId: "item-1",
    },
    newEnrichmentItem: {
      mapEnrichment: {
        destination: { locationName: "Porto" },
        origin: {
          latlng: { latitude: 38.72, longitude: -9.14 },
          locationName: "Lisbon",
        },
      },
    },
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { enrichment_id: "enrichment-1" });
});

test("a text enrichment goes to the end unless asked for the start", async () => {
  const first = await asked(addEnrichment, {
    ...album,
    at_start: true,
    enrichment: text("Summer"),
  });
  const last = await asked(addEnrichment, {
    ...album,
    enrichment: text("Autumn"),
  });
  assert.deepEqual(
    [first, last].map(({ changes }) => changes[0]?.body),
    [
      {
        albumPosition: { position: "FIRST_IN_ALBUM" },
        newEnrichmentItem: { textEnrichment: { text: "Summer" } },
      },
      {
        albumPosition: { position: "LAST_IN_ALBUM" },
        newEnrichmentItem: { textEnrichment: { text: "Autumn" } },
      },
    ]
  );
});

test("adding and removing items sends their ids to the album's batch methods", async () => {
  const added = await asked(addAlbumItems, { ...album, items: [one, two] });
  const removed = await asked(removeAlbumItems, { ...album, items: [two] });
  assert.deepEqual(
    [added, removed].map(({ changes }) =>
      changes.map(({ body, path }) => ({ body, path }))
    ),
    [
      [
        {
          body: { mediaItemIds: ["item-1", "item-2"] },
          path: "/v1/albums/album-1:batchAddMediaItems",
        },
      ],
      [
        {
          body: { mediaItemIds: ["item-2"] },
          path: "/v1/albums/album-1:batchRemoveMediaItems",
        },
      ],
    ]
  );
  assert.ok(added.result._tag === "Success");
  assert.ok(removed.result._tag === "Success");
  assert.deepEqual(
    [added.result.success, removed.result.success],
    [{ added: 2 }, { removed: 1 }]
  );
});

test("describing an item changes only its description", async () => {
  const { changes } = await asked(updateLibraryItem, describing);
  assert.deepEqual(changes, [
    {
      account: "personal",
      body: { description: "Tomatoes in July" },
      method: "PATCH",
      path: "/v1/mediaItems/item-1",
      query: { updateMask: "description" },
      service: "google-photos-library",
    },
  ]);
});

test("without the person's approval nothing is asked of Google", async () => {
  const made = await Promise.all([
    asked(updateAlbum, { ...album, title: "New" }, false),
    asked(addEnrichment, { ...album, enrichment: text("Summer") }, false),
    asked(addAlbumItems, { ...album, items: [one] }, false),
    asked(removeAlbumItems, { ...album, items: [one] }, false),
    asked(updateLibraryItem, describing, false),
  ]);
  for (const { result, sent } of made) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NeedsPersonApproval");
    assert.deepEqual(sent, []);
  }
});

test("an album or item that is called otherwise now is left as it is", async () => {
  const other = { ...album, album_title: "Kitchen" };
  const wrong = { filename: "beach.jpg", id: "item-1" };
  const made = await Promise.all([
    asked(updateAlbum, { ...other, title: "New" }),
    asked(updateAlbum, { ...album, cover: wrong }),
    asked(addEnrichment, { ...other, enrichment: text("Summer") }),
    asked(addAlbumItems, { ...other, items: [one] }),
    asked(addAlbumItems, { ...album, items: [two, wrong] }),
    asked(removeAlbumItems, { ...album, items: [wrong] }),
    asked(updateLibraryItem, { ...describing, ...wrong }),
    asked(updateLibraryItem, { ...describing, description_now: "Beans" }),
    asked(addEnrichment, {
      ...album,
      after_item: wrong,
      enrichment: text("Summer"),
    }),
  ]);
  for (const { changes, result } of made) {
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof NotAsApproved);
    assert.deepEqual(changes, []);
  }
});

const lineOf = async <I>(
  describe: FunctionSpec<
    { readonly arguments: I },
    { readonly summary: string },
    never
  >,
  input: I
) => {
  const { run } = withConnect(functions, answer);
  const result = await run(call(describe, { arguments: input }));
  assert.ok(result._tag === "Success");
  assert.ok(result.success.summary.length <= 256, result.success.summary);
  return result.success.summary;
};

interface Shown<I> {
  readonly crowd: Partial<I>;
  readonly held: Readonly<Record<string, string>>;
  readonly plain: I;
  readonly samples: readonly Partial<I>[];
}

/** Every field is in the line, each change of one on its own changes it, and `crowd` hides none. */
const showsEach = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Parameters<typeof lineOf<I>>[0],
  { crowd, held, plain, samples }: Shown<I>
) => {
  assert.deepEqual(
    await unshownFields({
      contract,
      crowd,
      held,
      lineOf: async (input) => await lineOf(describe, input),
      plain,
      samples,
    }),
    []
  );
};
const elsewhere = [{ account: "work" }, { album_title: "Kitchen" }];

test("the lines name the album, the items and what changes, field by field", async () => {
  assert.equal(
    await lineOf(describeAddAlbumItems, { ...album, items: [one, two] }),
    'Put 2 items ("item-1.jpg", "item-2.jpg") into the Google Photos album "Garden". Whoever the album is shared with sees it. As account "personal" (album-1)'
  );
  const crowd = { album_title: "Garden ".repeat(60) };
  const ALBUM = "the album's title, which has to be that album's";
  const ITEM = "the file name beside it, which has to be that item's";
  const ofItems = {
    crowd,
    held: { id: ALBUM, "items[].id": ITEM },
    plain: { ...album, items: [one, two] },
    samples: [
      ...elsewhere,
      { items: [one] },
      { items: [{ ...one, filename: "beach.jpg" }, two] },
    ],
  };
  await showsEach(addAlbumItems, describeAddAlbumItems, ofItems);
  await showsEach(removeAlbumItems, describeRemoveAlbumItems, ofItems);
  await showsEach(updateAlbum, describeUpdateAlbum, {
    crowd: { title: "New ".repeat(100) },
    held: { "cover.id": ITEM, id: ALBUM },
    plain: { ...album, cover: one, title: "New" },
    samples: [
      ...elsewhere,
      { cover: { ...one, filename: "beach.jpg" } },
      { title: "Newer" },
    ],
  });
  const lisbon = { latitude: 38.72, longitude: -9.14, name: "Lisbon" };
  const porto = { latitude: 41.1, longitude: -8.6, name: "Porto" };
  const places = (place: typeof lisbon) => [
    { ...place, name: "Faro" },
    { ...place, latitude: 1 },
    { ...place, longitude: 2 },
  ];
  await showsEach(addEnrichment, describeAddEnrichment, {
    crowd: { album_title: "Garden ".repeat(60) },
    held: {
      after_enrichment_id:
        "Google names no enrichment, so the line says that it is a place in the album",
      "after_item.id": ITEM,
      "enrichment.kind": "each kind reads otherwise",
      id: ALBUM,
    },
    plain: { ...album, enrichment: text("Summer") },
    samples: [
      ...elsewhere,
      { enrichment: text("Autumn") },
      ...[lisbon, ...places(lisbon)].map((place) => ({
        enrichment: { kind: "location" as const, place },
      })),
      { enrichment: { kind: "location", place: { name: "Lisbon" } } },
      ...[porto, ...places(porto)].map((to) => ({
        enrichment: { from: lisbon, kind: "map" as const, to },
      })),
      ...places(lisbon).map((from) => ({
        enrichment: { from, kind: "map" as const, to: porto },
      })),
      { at_start: true },
      { after_item: one },
      { after_item: { ...one, filename: "beach.jpg" } },
      { after_enrichment_id: "enrichment-1" },
    ],
  });
  await showsEach(updateLibraryItem, describeUpdateLibraryItem, {
    crowd: { description: "Tomatoes ".repeat(60) },
    held: { id: ITEM },
    plain: describing,
    samples: [
      { account: "work" },
      { description: "Beans" },
      { description_now: "" },
      { filename: "item-2.jpg" },
    ],
  });
});

/** Fifty items with long file names. */
const named = (length: number) =>
  Array.from({ length: 50 }, (_, n) => ({
    filename: `IMG_${n}_${"x".repeat(length)}.jpg`,
    id: `item-${n}`,
  }));

test("a line names as many items as it takes, each whole, and says how many more there are", async () => {
  const line = await lineOf(describeAddAlbumItems, {
    ...album,
    items: named(40),
  });
  assert.match(
    line,
    /^Put 50 items \("IMG_0_x{40}\.jpg"(?:, "IMG_\d_x{40}\.jpg")* and \d+ more\) into the Google Photos album "Garden"/u
  );
  // Not even one fits whole: the call is refused, and says so.
  assert.match(
    await lineOf(describeAddAlbumItems, { ...album, items: named(250) }),
    /^This will be refused: /u
  );
});

test("a title is cut only where the whole one does not fit, a map placed after an item included", async () => {
  const from = { latitude: 38.722252, longitude: -9.139337, name: "Lisbon" };
  const to = { latitude: 41.157944, longitude: -8.629105, name: "Porto" };
  const lines = await Promise.all(
    [20, 53, 60, 61, 100].map(
      async (length) =>
        await lineOf(describeAddEnrichment, {
          ...album,
          after_item: { ...one, filename: "PXL_20261224_201530123.MP.jpg" },
          album_title: "T".repeat(length),
          enrichment: { from, kind: "map", to },
        })
    )
  );
  for (const said of lines) {
    assert.match(
      said,
      /^Add a map from "Lisbon".* after "PXL_\d+_\d+\.MP\.jpg"\./u
    );
  }
  assert.match(lines[0] ?? "", /album "T{20}",/u);
  assert.match(lines[4] ?? "", /album "T+…",/u);
  // Alone, a long title stands whole.
  assert.match(
    await lineOf(describeAddAlbumItems, {
      ...album,
      album_title: "T".repeat(90),
      items: [one],
    }),
    /album "T{90}"\./u
  );
});

test("a field a change does not take is refused by its name, before anyone is asked", async () => {
  const { run, sent } = withConnect(functions, answer);
  const loose = defineFunction({ ...addAlbumItems, input: Schema.Unknown });
  const result = await run(
    call(loose, { ...album, items: [one], item_ids: ["item-1"] })
  );
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /takes no field item_ids/u);
  assert.deepEqual(sent, []);
});
