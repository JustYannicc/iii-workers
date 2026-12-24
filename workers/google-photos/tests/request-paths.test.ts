// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import { Layer } from "effect";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import {
  addAlbumItems,
  addEnrichment,
  batchGetLibraryItems,
  deleteSession,
  getAlbum,
  getLibraryItem,
  getSession,
  libraryAddToAlbum,
  libraryGet,
  libraryRemoveFromAlbum,
  removeAlbumItems,
  updateAlbum,
  updateLibraryItem,
} from "../src/contracts.ts";
import { functions as served } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const gate = new GateStandIn();
const functions = Layer.merge(served, serve(gate.consume)).pipe(
  Layer.provide(
    settings.of({
      batchConcurrency: 1,
      exportBucket: "photos",
      exportEntryMaxMegabytes: 200,
    })
  )
);

// Album, item and session ids are letters, digits, _ and - (connect/service's Id), so nothing in
// them needs encoding; the `:verb` after an album id stays a literal colon.
const ALBUM = "Album_1-a";
const ITEM = "Item_2-b";
const SESSION = "4e0c8a2e-1b2d-4c3a";

// What the stand-in answers has no title and no file name.
const IN_ALBUM = { account: "personal", album_title: "", id: ALBUM };
const UNNAMED = { filename: "", id: ITEM };
const FROM_LAYER = { album_id: ALBUM, album_title: "", photos: [UNNAMED] };

type Call = Effect.Effect<unknown, unknown, IIIWorker>;

/** A call the person approved, as the agent harness makes it. */
const approved = <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) => {
  gate.allow(spec, input, "s_1");
  return call(spec, input, { metadata: { __harness_session: "s_1" } });
};

const cases: readonly (readonly [
  string,
  Call,
  readonly string[],
  /** The worker that calls; an agent's harness unless given. */
  string?,
])[] = [
  [
    "getting an album",
    call(getAlbum, { account: "personal", id: ALBUM }),
    ["GET /v1/albums/Album_1-a"],
  ],
  [
    "renaming an album",
    approved(updateAlbum, {
      ...IN_ALBUM,
      title: "Q3 plan/draft",
    }),
    ["GET /v1/albums/Album_1-a", "PATCH /v1/albums/Album_1-a?updateMask=title"],
  ],
  [
    "changing an album's title and cover",
    approved(updateAlbum, {
      ...IN_ALBUM,
      cover: UNNAMED,
      title: "Q3 plan/draft",
    }),
    [
      "GET /v1/albums/Album_1-a",
      "GET /v1/mediaItems/Item_2-b",
      "PATCH /v1/albums/Album_1-a?updateMask=title%2CcoverPhotoMediaItemId",
    ],
  ],
  [
    "adding an enrichment to an album",
    approved(addEnrichment, {
      ...IN_ALBUM,
      enrichment: { kind: "text", text: "a b+c@d/e" },
    }),
    ["GET /v1/albums/Album_1-a", "POST /v1/albums/Album_1-a:addEnrichment"],
  ],
  [
    "adding items to an album",
    approved(addAlbumItems, { ...IN_ALBUM, items: [UNNAMED] }),
    [
      "GET /v1/albums/Album_1-a",
      "GET /v1/mediaItems/Item_2-b",
      "POST /v1/albums/Album_1-a:batchAddMediaItems",
    ],
  ],
  [
    "removing items from an album",
    approved(removeAlbumItems, { ...IN_ALBUM, items: [UNNAMED] }),
    [
      "GET /v1/albums/Album_1-a",
      "GET /v1/mediaItems/Item_2-b",
      "POST /v1/albums/Album_1-a:batchRemoveMediaItems",
    ],
  ],
  [
    "getting a library item",
    call(getLibraryItem, { account: "personal", id: ITEM }),
    ["GET /v1/mediaItems/Item_2-b"],
  ],
  [
    "getting library items one by one",
    call(batchGetLibraryItems, { account: "personal", ids: [ITEM, "item-3"] }),
    ["GET /v1/mediaItems/Item_2-b", "GET /v1/mediaItems/item-3"],
  ],
  [
    "describing a library item",
    approved(updateLibraryItem, {
      account: "personal",
      description: "Q3 plan/draft",
      description_now: "",
      ...UNNAMED,
    }),
    [
      "GET /v1/mediaItems/Item_2-b",
      "PATCH /v1/mediaItems/Item_2-b?updateMask=description",
    ],
  ],
  [
    "getting a picking session",
    call(getSession, { account: "personal", id: SESSION }),
    ["GET /v1/sessions/4e0c8a2e-1b2d-4c3a"],
  ],
  [
    "deleting a picking session",
    call(deleteSession, { account: "personal", id: SESSION }),
    ["DELETE /v1/sessions/4e0c8a2e-1b2d-4c3a"],
  ],
  [
    "getting a photo for the photos layer",
    call(libraryGet, { id: ITEM }),
    ["GET /v1/mediaItems/Item_2-b"],
  ],
  [
    "adding photos to an album for the photos layer",
    call(libraryAddToAlbum, FROM_LAYER),
    [
      "GET /v1/albums/Album_1-a",
      "GET /v1/mediaItems/Item_2-b",
      "POST /v1/albums/Album_1-a:batchAddMediaItems",
    ],
    "photos",
  ],
  [
    "removing photos from an album for the photos layer",
    call(libraryRemoveFromAlbum, FROM_LAYER),
    [
      "GET /v1/albums/Album_1-a",
      "GET /v1/mediaItems/Item_2-b",
      "POST /v1/albums/Album_1-a:batchRemoveMediaItems",
    ],
    "photos",
  ],
];

for (const [name, effect, expected, worker = "harness"] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(
      functions,
      // An item, so a batch reads on to its next id.
      { body: { id: ITEM }, status: 200 },
      { caller: { worker } }
    );
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
