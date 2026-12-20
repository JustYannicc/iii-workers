// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import { Layer } from "effect";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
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

const functions = served.pipe(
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

type Call = Effect.Effect<unknown, unknown, IIIWorker>;

const cases: readonly (readonly [string, Call, readonly string[]])[] = [
  [
    "getting an album",
    call(getAlbum, { account: "personal", id: ALBUM }),
    ["GET /v1/albums/Album_1-a"],
  ],
  [
    "renaming an album",
    call(updateAlbum, {
      account: "personal",
      id: ALBUM,
      title: "Q3 plan/draft",
    }),
    ["PATCH /v1/albums/Album_1-a?updateMask=title"],
  ],
  [
    "changing an album's title and cover",
    call(updateAlbum, {
      account: "personal",
      cover_item_id: ITEM,
      id: ALBUM,
      title: "Q3 plan/draft",
    }),
    ["PATCH /v1/albums/Album_1-a?updateMask=title%2CcoverPhotoMediaItemId"],
  ],
  [
    "adding an enrichment to an album",
    call(addEnrichment, {
      account: "personal",
      enrichment: { kind: "text", text: "a b+c@d/e" },
      id: ALBUM,
    }),
    ["POST /v1/albums/Album_1-a:addEnrichment"],
  ],
  [
    "adding items to an album",
    call(addAlbumItems, { account: "personal", id: ALBUM, item_ids: [ITEM] }),
    ["POST /v1/albums/Album_1-a:batchAddMediaItems"],
  ],
  [
    "removing items from an album",
    call(removeAlbumItems, {
      account: "personal",
      id: ALBUM,
      item_ids: [ITEM],
    }),
    ["POST /v1/albums/Album_1-a:batchRemoveMediaItems"],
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
    call(updateLibraryItem, {
      account: "personal",
      description: "Q3 plan/draft",
      id: ITEM,
    }),
    ["PATCH /v1/mediaItems/Item_2-b?updateMask=description"],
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
    call(libraryAddToAlbum, { album_id: ALBUM, photo_ids: [ITEM] }),
    ["POST /v1/albums/Album_1-a:batchAddMediaItems"],
  ],
  [
    "removing photos from an album for the photos layer",
    call(libraryRemoveFromAlbum, { album_id: ALBUM, photo_ids: [ITEM] }),
    ["POST /v1/albums/Album_1-a:batchRemoveMediaItems"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, {
      // An item, so a batch reads on to its next id.
      body: { id: ITEM },
      status: 200,
    });
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
