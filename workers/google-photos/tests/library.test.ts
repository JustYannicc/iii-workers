// The Library functions on a test worker with a stand-in for connect: what they ask connect to
// send through the google-photos-library service, and what they make of Google's answers, in the shapes
// Google documents. No engine, no connect, no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import type { Answer } from "connect/testing";
import { Layer } from "effect";
import { call } from "iii-effect";

import {
  addAlbumItems,
  addEnrichment,
  batchGetLibraryItems,
  createAlbum,
  deleteAlbum,
  describeJoinSharedAlbum,
  describeOrderPrints,
  describeShare,
  describeUpdateSettings,
  share,
  orderPrints,
  updateSettings,
  downloadMedia,
  getLibraryItem,
  joinSharedAlbum,
  leaveSharedAlbum,
  listPeople,
  listAlbums,
  removeAlbumItems,
  searchLibraryItems,
  updateAlbum,
  updateLibraryItem,
  updateMyAlbum,
} from "../src/contracts.ts";
import { functions as served } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const functions = served.pipe(
  Layer.provide(settings.of({ batchConcurrency: 10 }))
);

const ok = (body: unknown): Answer => ({ body, status: 200 });

const album = {
  coverPhotoBaseUrl: "https://lh3.googleusercontent.com/cover-1",
  coverPhotoMediaItemId: "item-1",
  id: "album-1",
  isWriteable: true,
  mediaItemsCount: "2",
  productUrl: "https://photos.google.com/lr/album/album-1",
  title: "Garden",
};

const item = {
  baseUrl: "https://lh3.googleusercontent.com/item-1",
  description: "Tomatoes in July",
  filename: "IMG_0001.jpg",
  id: "item-1",
  mediaMetadata: {
    creationTime: "2026-07-14T18:02:11Z",
    height: "3024",
    photo: { cameraMake: "Example" },
    width: "4032",
  },
  mimeType: "image/jpeg",
  productUrl: "https://photos.google.com/lr/photo/item-1",
};

await test("making an album sends its title to the Library and answers it with numbers as numbers", async () => {
  const { run, sent } = withConnect(functions, ok(album));
  const result = await run(
    call(createAlbum, { account: "personal", title: "Garden" })
  );
  assert.deepEqual(sent, [
    {
      account: "personal",
      body: { album: { title: "Garden" } },
      method: "POST",
      path: "/v1/albums",
      service: "google-photos-library",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    cover_item_id: "item-1",
    id: "album-1",
    item_count: 2,
    link: "https://photos.google.com/lr/album/album-1",
    title: "Garden",
    writable: true,
  });
});

await test("listing albums pages through them, and an empty library is an empty list", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const result = await run(call(listAlbums, { limit: 5, page_token: "p2" }));
  assert.deepEqual(sent[0]?.query, { pageSize: "5", pageToken: "p2" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { albums: [], next_page_token: null });
});

await test("changing an album names only what was given in the update mask", async () => {
  const { run, sent } = withConnect(functions, ok(album));
  await run(call(updateAlbum, { id: "album-1", title: "Garden 2026" }));
  assert.deepEqual(sent[0], {
    body: { title: "Garden 2026" },
    method: "PATCH",
    path: "/v1/albums/album-1",
    query: { updateMask: "title" },
    service: "google-photos-library",
  });
});

await test("changing an album with nothing to change is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, ok(album));
  const result = await run(call(updateAlbum, { id: "album-1" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

await test("a map enrichment after an item is sent as Google's journey, with a place without coordinates by name only", async () => {
  const { run, sent } = withConnect(
    functions,
    ok({ enrichmentItem: { id: "enrichment-1" } })
  );
  const result = await run(
    call(addEnrichment, {
      after_item_id: "item-1",
      enrichment: {
        from: { latitude: 38.72, longitude: -9.14, name: "Lisbon" },
        kind: "map",
        to: { name: "Porto" },
      },
      id: "album-1",
    })
  );
  assert.equal(sent[0]?.path, "/v1/albums/album-1:addEnrichment");
  assert.deepEqual(sent[0]?.body, {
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

await test("a text enrichment goes to the end unless asked for the start", async () => {
  const { run, sent } = withConnect(
    functions,
    ok({ enrichmentItem: { id: "e2" } })
  );
  await run(
    call(addEnrichment, {
      at_start: true,
      enrichment: { kind: "text", text: "Summer" },
      id: "album-1",
    })
  );
  await run(
    call(addEnrichment, {
      enrichment: { kind: "text", text: "Autumn" },
      id: "album-1",
    })
  );
  assert.deepEqual(
    sent.map((each) => each.body),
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

await test("adding and removing items sends their ids to the album's batch methods", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const added = await run(
    call(addAlbumItems, { id: "album-1", item_ids: ["item-1", "item-2"] })
  );
  const removed = await run(
    call(removeAlbumItems, { id: "album-1", item_ids: ["item-2"] })
  );
  assert.deepEqual(
    sent.map(({ body, path }) => ({ body, path })),
    [
      {
        body: { mediaItemIds: ["item-1", "item-2"] },
        path: "/v1/albums/album-1:batchAddMediaItems",
      },
      {
        body: { mediaItemIds: ["item-2"] },
        path: "/v1/albums/album-1:batchRemoveMediaItems",
      },
    ]
  );
  assert.ok(added._tag === "Success" && removed._tag === "Success");
  assert.deepEqual(
    [added.success, removed.success],
    [{ added: 2 }, { removed: 1 }]
  );
});

await test("an item says whether it is a photo or a video, and its size as numbers", async () => {
  const { run, sent } = withConnect(functions, ok(item));
  const result = await run(call(getLibraryItem, { id: "item-1" }));
  assert.equal(sent[0]?.path, "/v1/mediaItems/item-1");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    created_at: "2026-07-14T18:02:11Z",
    description: "Tomatoes in July",
    filename: "IMG_0001.jpg",
    height: 3024,
    id: "item-1",
    link: "https://photos.google.com/lr/photo/item-1",
    mime_type: "image/jpeg",
    type: "PHOTO",
    width: 4032,
  });
});

await test("reading many items answers each, and one Google cannot find does not sink the rest", async () => {
  const { run, sent } = withConnect(functions, (request) =>
    request.path.endsWith("/gone")
      ? {
          body: {
            error: { code: 404, message: "Requested entity was not found." },
          },
          status: 404,
        }
      : ok(item)
  );
  const result = await run(
    call(batchGetLibraryItems, { ids: ["item-1", "gone"] })
  );
  assert.equal(sent.length, 2);
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.results.map(({ id, item: found, reason }) => ({
      found: found !== null,
      id,
      reason,
    })),
    [
      { found: true, id: "item-1", reason: null },
      {
        found: false,
        id: "gone",
        reason:
          "Google Photos Library answered HTTP 404: Requested entity was not found.",
      },
    ]
  );
});

await test("a search sends only the filters given, with a day range and the oldest first", async () => {
  const { run, sent } = withConnect(functions, ok({ mediaItems: [item] }));
  const result = await run(
    call(searchLibraryItems, {
      categories: ["FOOD", "GARDENS"],
      from: "2026-07-01",
      oldest_first: true,
      type: "PHOTO",
    })
  );
  assert.deepEqual(sent[0], {
    body: {
      filters: {
        contentFilter: { includedContentCategories: ["FOOD", "GARDENS"] },
        dateFilter: {
          ranges: [
            {
              endDate: { day: 31, month: 12, year: 9999 },
              startDate: { day: 1, month: 7, year: 2026 },
            },
          ],
        },
        mediaTypeFilter: { mediaTypes: ["PHOTO"] },
      },
      orderBy: "MediaMetadata.creation_time",
    },
    method: "POST",
    path: "/v1/mediaItems:search",
    service: "google-photos-library",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.items.length, 1);
});

await test("a search by album sends the album alone, and an album with filters is refused", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  await run(call(searchLibraryItems, { album_id: "album-1" }));
  const both = await run(
    call(searchLibraryItems, { album_id: "album-1", type: "VIDEO" })
  );
  assert.deepEqual(
    sent.map((each) => each.body),
    [{ albumId: "album-1" }]
  );
  assert.ok(both._tag === "Failure");
});

await test("describing an item changes only its description", async () => {
  const { run, sent } = withConnect(functions, ok(item));
  await run(
    call(updateLibraryItem, { description: "Tomatoes in July", id: "item-1" })
  );
  assert.deepEqual(sent[0], {
    body: { description: "Tomatoes in July" },
    method: "PATCH",
    path: "/v1/mediaItems/item-1",
    query: { updateMask: "description" },
    service: "google-photos-library",
  });
});

await test("an id that is not an id never becomes part of the address", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const results = [
    await run(call(getLibraryItem, { id: "../albums" })),
    await run(call(addAlbumItems, { id: "album-1:share", item_ids: ["i"] })),
    await run(call(batchGetLibraryItems, { ids: ["ok", "../x"] })),
  ];
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
});

await test("a refused combination says what was expected", async () => {
  const { run } = withConnect(functions, ok({}));
  const result = await run(
    call(searchLibraryItems, { album_id: "album-1", type: "VIDEO" })
  );
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /either album_id or filters/u);
});

await test("an empty album, whose count Google leaves out, holds 0 items", async () => {
  const { run } = withConnect(functions, ok({ id: "album-2", title: "New" }));
  const result = await run(call(createAlbum, { title: "New" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.item_count, 0);
});

await test("a rate limit while reading many items fails the call instead of reading as missing", async () => {
  const { run } = withConnect(functions, {
    body: { error: { code: 429, message: "Quota exceeded." } },
    status: 429,
  });
  const result = await run(
    call(batchGetLibraryItems, { ids: ["item-1", "item-2"] })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "ServiceRefused"
  );
});

await test("ambiguous inputs are refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const results = [
    await run(
      call(addEnrichment, {
        after_item_id: "item-1",
        at_start: true,
        enrichment: { kind: "text", text: "Both" },
        id: "album-1",
      })
    ),
    await run(
      call(addEnrichment, {
        enrichment: { kind: "location", place: { latitude: 1, name: "Half" } },
        id: "album-1",
      })
    ),
    await run(
      call(removeAlbumItems, { id: "album-1", item_ids: ["item-1", "item-1"] })
    ),
  ];
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.deepEqual(sent, []);
});

await test("what is not built yet refuses with the route planned, and sends nothing", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const browse = await run(call(listPeople, { account: "personal" }));
  const download = await run(
    call(downloadMedia, {
      id: "picked-1",
      session_id: "s1",
      source: "picked",
      type: "VIDEO",
    })
  );
  const elsewhere = await run(
    call(downloadMedia, {
      id: "",
      source: "picked",
      type: "PHOTO",
    })
  );
  const deleted = await run(call(deleteAlbum, { id: "album-1" }));
  assert.ok(
    elsewhere._tag === "Failure" && elsewhere.failure._tag !== "NotOffered"
  );
  assert.ok(
    deleted._tag === "Failure" && deleted.failure._tag === "NotOffered"
  );
  assert.ok(browse._tag === "Failure" && browse.failure._tag === "NotOffered");
  assert.equal(browse.failure.why, "not_in_api");
  assert.match(
    browse.failure.message,
    /^Google's API does not offer the people and pets Google Photos recognises; planned route: Google Photos' own pages at photos.google.com, signed in as the person, through the shared web-sessions route/u
  );
  assert.ok(
    download._tag === "Failure" && download.failure._tag === "NotOffered"
  );
  assert.equal(download.failure.why, "needs_connect");
  assert.deepEqual(sent, []);
});

await test("a refusing function still checks its input, as it will once built", async () => {
  const { run } = withConnect(functions, ok({}));
  const nothing = await run(call(share, { album_id: "a1" }));
  const both = await run(
    call(share, { album_id: "a1", item_ids: ["i1"], link: true })
  );
  const fine = await run(call(share, { album_id: "a1", link: true }));
  const noOne = await run(
    call(share, { album_id: "a1", link: false, with: [] })
  );
  assert.ok(
    nothing._tag === "Failure" && nothing.failure._tag !== "NotOffered"
  );
  assert.ok(noOne._tag === "Failure" && noOne.failure._tag !== "NotOffered");
  assert.ok(both._tag === "Failure" && both.failure._tag !== "NotOffered");
  assert.ok(fine._tag === "Failure" && fine.failure._tag === "NotOffered");
});

await test("Google's base URLs, which may fetch the bytes, reach no answer", async () => {
  const { run } = withConnect(functions, (request) => {
    if (request.path.startsWith("/v1/albums")) {
      return ok({ albums: [album] });
    }
    return request.path === "/v1/mediaItems/item-1"
      ? ok(item)
      : ok({ mediaItems: [item] });
  });
  const answers = [
    await run(call(listAlbums, {})),
    await run(call(getLibraryItem, { id: "item-1" })),
    await run(call(searchLibraryItems, { type: "PHOTO" })),
  ];
  for (const answer of answers) {
    assert.ok(answer._tag === "Success");
    assert.doesNotMatch(JSON.stringify(answer.success), /googleusercontent/u);
  }
});

await test("every write in the person's name refuses before it would ask the person, and sends nothing", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const answers = [
    await run(
      call(share, { album_id: "album-1", with: ["someone@example.com"] })
    ),
    await run(
      call(orderPrints, {
        item_ids: ["item-1"],
        max_total: { amount: 2500, currency: "EUR" },
        product: "prints",
      })
    ),
    await run(call(updateSettings, { partner: "someone@example.com" })),
    await run(call(updateMyAlbum, { id: "album-1", title: "Garden" })),
    await run(
      call(joinSharedAlbum, { link: "https://photos.app.goo.gl/example" })
    ),
    await run(call(leaveSharedAlbum, { id: "album-1" })),
    await run(call(deleteAlbum, { id: "album-1" })),
  ];
  assert.deepEqual(
    answers.map((answer) =>
      answer._tag === "Failure" ? answer.failure._tag : "Success"
    ),
    Array.from({ length: 7 }, () => "NotOffered")
  );
  assert.equal(sent.length, 0);
});

await test("an approval line says what is shared, how much in ISO 4217's decimals, and every setting a call changes", async () => {
  const { run } = withConnect(functions, ok({}));
  const prints = async (amount: number, currency: string) =>
    await run(
      call(describeOrderPrints, {
        arguments: {
          item_ids: ["item-1"],
          max_total: { amount, currency },
          product: "prints",
        },
      })
    );
  const lines = [
    await prints(2550, "EUR"),
    await prints(5000, "JPY"),
    await prints(1500, "KWD"),
    // ISO 4217 gives these 2 and 3 decimals, where display data gives none.
    await prints(1_000_000, "HUF"),
    await prints(25_000, "IQD"),
    await run(
      call(describeShare, {
        arguments: { album_id: "album-1", with: ["someone@example.com"] },
      })
    ),
    await run(
      call(describeShare, {
        arguments: { item_ids: ["i1", "i2", "i3", "i4", "i5"], link: true },
      })
    ),
    await run(
      call(describeUpdateSettings, {
        arguments: { face_groups: false, memories: true },
      })
    ),
    await run(
      call(describeJoinSharedAlbum, {
        arguments: { link: "https://photos.app.goo.gl/example" },
      })
    ),
  ];
  assert.deepEqual(
    lines.map((line) => (line._tag === "Success" ? line.success.summary : "")),
    [
      "Order prints of 1 photos from Google account default, paying at most 25.50 EUR",
      "Order prints of 1 photos from Google account default, paying at most 5000 JPY",
      "Order prints of 1 photos from Google account default, paying at most 1.500 KWD",
      "Order prints of 1 photos from Google account default, paying at most 10000.00 HUF",
      "Order prints of 1 photos from Google account default, paying at most 25.000 IQD",
      "Share the album album-1 of Google account default with someone@example.com",
      "Share 5 photos (i1, i2, i3 and 2 more) of Google account default with anyone with the link",
      "Change Google Photos settings of account default: face groups off, memories on",
      "Join the shared album at https://photos.app.goo.gl/example as Google account default, which its owner and members see",
    ]
  );
});
