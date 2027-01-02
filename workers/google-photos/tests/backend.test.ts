// google-photos as a library behind the photos layer: the backend contract's functions on a test
// worker with a stand-in for connect (and for google-drive, for the exports), in the shapes Google
// documents. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Answer } from "connect/testing";
import { QuestionOpen } from "connect/tool-contract";
import { Effect, Layer } from "effect";
import { listFiles } from "google-drive/contracts";
import { call, CallFailed, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  libraryVersion,
  libraryCreateAlbum,
  libraryGet,
  libraryList,
  libraryListAlbums,
  librarySearch,
  listExports,
} from "../src/contracts.ts";
import { driveFailure } from "../src/exports.ts";
import { functions as served } from "../src/functions.ts";
import { asLibrary } from "../src/library-failures.ts";
import { settings } from "../src/settings.ts";

const driveAsked: unknown[] = [];
// Whether the stand-in for google-drive says it could not search every drive.
let driveIncomplete = false;
const drive = serve(
  implement(listFiles, (input) => {
    driveAsked.push(input);
    return Effect.succeed({
      files:
        input.query?.includes("takeout-") === true
          ? [
              {
                id: "takeout-file-1",
                mime_type: "application/zip",
                modified_at: "2026-12-01T08:00:00Z",
                name: "takeout-20261201T080000Z-001.zip",
                web_link: "https://drive.google.com/file/d/takeout-file-1/view",
              },
              {
                id: "notes-1",
                mime_type: "application/vnd.google-apps.document",
                modified_at: "2026-11-01T08:00:00Z",
                name: "takeout-checklist",
                web_link: null,
              },
            ]
          : [],
      incomplete: driveIncomplete,
      next_page_token: null,
    });
  })
);

const configured = served.pipe(
  Layer.provide(
    settings.of({
      batchConcurrency: 10,
      exportBucket: "photos",
      exportEntryMaxMegabytes: 200,
    })
  )
);
const functions = Layer.mergeAll(configured, drive);

const ok = (body: Answer["body"]): Answer => ({ body, status: 200 });

const item = {
  baseUrl: "https://lh3.googleusercontent.com/item-1",
  filename: "IMG_0001.jpg",
  id: "item-1",
  mediaMetadata: {
    creationTime: "2026-07-14T18:02:11Z",
    height: "3024",
    photo: {},
    width: "4032",
  },
  mimeType: "image/jpeg",
  productUrl: "https://photos.google.com/lr/photo/item-1",
};

test("listing asks the Library API for this app's photos and says the rest is left out", async () => {
  const { run, sent } = withConnect(
    functions,
    ok({ mediaItems: [item], nextPageToken: "n2" })
  );
  const result = await run(
    call(libraryList, { account: "personal", limit: 5 })
  );
  assert.deepEqual(sent, [
    {
      account: "personal",
      method: "GET",
      path: "/v1/mediaItems",
      query: { pageSize: "5" },
      service: "google-photos-library",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.photos, [
    {
      description: null,
      filename: "IMG_0001.jpg",
      height: 3024,
      id: "item-1",
      link: "https://photos.google.com/lr/photo/item-1",
      mime_type: "image/jpeg",
      taken_at: "2026-07-14T18:02:11Z",
      type: "PHOTO",
      width: 4032,
    },
  ]);
  assert.equal(result.success.next_cursor, "n2");
  assert.match(
    result.success.partial?.reason ?? "",
    /only what this app added/u
  );
  assert.match(result.success.partial?.route ?? "", /web-sessions route/u);
});

test("an album's photos are a search by album", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const result = await run(call(libraryList, { album_id: "album-1" }));
  assert.deepEqual(sent[0]?.body, { albumId: "album-1" });
  assert.equal(sent[0]?.path, "/v1/mediaItems:search");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.photos, []);
  // A page further on: the limit and the cursor go in the body, as Google's pageSize and pageToken.
  const next = await run(
    call(libraryList, { album_id: "album-1", cursor: "page-2", limit: 25 })
  );
  assert.ok(next._tag === "Success");
  assert.deepEqual(sent[1]?.body, {
    albumId: "album-1",
    pageSize: 25,
    pageToken: "page-2",
  });
});

test("a search by kind and days goes to Google's filters; a search by words is not in the API", async () => {
  const { run, sent } = withConnect(functions, ok({ mediaItems: [item] }));
  const filtered = await run(
    call(librarySearch, { from: "2026-07-01", type: "PHOTO" })
  );
  const words = await run(call(librarySearch, { text: "dog on the beach" }));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]?.body, {
    filters: {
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
  });
  assert.ok(filtered._tag === "Success");
  assert.ok(words._tag === "Failure" && words.failure._tag === "NotOffered");
  assert.equal(words.failure.why, "not_in_api");
});

test("an unknown photo is NotFound; Google failing a read is LibraryUnavailable", async () => {
  const { run } = withConnect(functions, (request) =>
    request.path.endsWith("/gone")
      ? { body: { error: { code: 404, message: "Not found." } }, status: 404 }
      : {
          body: { error: { code: 500, message: "Backend error." } },
          status: 500,
        }
  );
  const gone = await run(call(libraryGet, { id: "gone" }));
  const broken = await run(call(libraryGet, { id: "broken" }));
  assert.ok(gone._tag === "Failure" && gone.failure._tag === "NotFound");
  assert.ok(
    broken._tag === "Failure" && broken.failure._tag === "LibraryUnavailable"
  );
});

test("albums are this app's, said in partial", async () => {
  const { run } = withConnect(functions, (request) =>
    request.method === "GET"
      ? ok({
          albums: [{ id: "album-1", mediaItemsCount: "2", title: "Garden" }],
        })
      : ok({})
  );
  const albums = await run(call(libraryListAlbums, {}));
  assert.ok(albums._tag === "Success");
  assert.deepEqual(albums.success.albums, [
    { id: "album-1", item_count: 2, link: null, title: "Garden" },
  ]);
  assert.match(albums.success.partial?.reason ?? "", /albums this app made/u);
});

test("Takeout archives are found in the person's Drive through google-drive", async () => {
  const { run } = withConnect(functions, ok({}));
  const result = await run(
    call(listExports, { account: "personal", limit: 5 })
  );
  assert.deepEqual(driveAsked.at(-1), {
    account: "personal",
    limit: 5,
    order: "created",
    query:
      "name contains 'takeout-' and trashed = false and 'me' in owners and mimeType != 'application/vnd.google-apps.folder'",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.incomplete, false);
  assert.deepEqual(result.success.archives, [
    {
      id: "takeout-file-1",
      link: "https://drive.google.com/file/d/takeout-file-1/view",
      mime_type: "application/zip",
      modified_at: "2026-12-01T08:00:00Z",
      name: "takeout-20261201T080000Z-001.zip",
    },
  ]);
});

test("albums are asked 50 at most a page, as Google allows", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  await run(call(libraryListAlbums, { limit: 100 }));
  assert.deepEqual(sent[0]?.query, { pageSize: "50" });
});

test("a new album is made", async () => {
  const { run, sent } = withConnect(
    functions,
    ok({ id: "album-2", title: "Trip" })
  );
  const made = await run(call(libraryCreateAlbum, { title: "Trip" }));
  assert.deepEqual(sent[0]?.body, { album: { title: "Trip" } });
  assert.ok(made._tag === "Success");
  assert.deepEqual(made.success, {
    id: "album-2",
    item_count: 0,
    link: null,
    title: "Trip",
  });
});

test("what each refusal from Google means for a read and for a change", async () => {
  const { run } = withConnect(functions, (request) => {
    if (
      request.path === "/v1/mediaItems/limited" ||
      request.path === "/v1/albums"
    ) {
      return { body: { error: { code: 429, message: "Quota." } }, status: 429 };
    }
    if (request.path === "/v1/mediaItems/scoped") {
      return {
        body: { error: { code: 403, message: "Insufficient scopes." } },
        status: 403,
      };
    }
    if (request.path === "/v1/mediaItems:search") {
      return {
        body: { error: { code: 400, message: "Bad page token." } },
        status: 400,
      };
    }
    return {
      body: { error: { code: 404, message: "Not found." } },
      status: 404,
    };
  });
  const limited = await run(call(libraryGet, { id: "limited" }));
  const scoped = await run(call(libraryGet, { id: "scoped" }));
  const badToken = await run(
    call(libraryList, { album_id: "album-1", cursor: "nonsense" })
  );
  const limitedChange = await run(call(libraryCreateAlbum, { title: "Trip" }));
  const tags = [limited, scoped, badToken, limitedChange].map((each) =>
    each._tag === "Failure" ? each.failure._tag : "Success"
  );
  assert.deepEqual(tags, [
    "LibraryUnavailable",
    "LibraryRefused",
    "LibraryRefused",
    // A rate limit on a change: Google did nothing, so it is not OutcomeUnknown.
    "LibraryUnavailable",
  ]);
});

test("an album made under an id that is none may be there, and the failure says so", async () => {
  const { run, sent } = withConnect(
    functions,
    ok({ id: "?? odd", title: "Trip" })
  );
  const result = await run(call(libraryCreateAlbum, { title: "Trip" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "OutcomeUnknown", String(result.failure));
  assert.match(result.failure.message, /look before sending it again/u);
  assert.equal(sent.length, 1);
});

test("Drive saying it could not search every drive reaches the caller", async () => {
  driveIncomplete = true;
  const { run } = withConnect(functions, ok({}));
  const result = await run(call(listExports, {}));
  driveIncomplete = false;
  assert.ok(result._tag === "Success");
  assert.equal(result.success.incomplete, true);
});

test("a malformed album id without a page token is NotFound, and a size of 0 is none", async () => {
  const { run } = withConnect(functions, (request) =>
    request.path === "/v1/mediaItems:search"
      ? { body: { error: { code: 400, message: "Bad request." } }, status: 400 }
      : ok({
          ...item,
          mediaMetadata: {
            creationTime: "2026-07-14T18:02:11Z",
            height: "0",
            video: {},
            width: "0",
          },
        })
  );
  const album = await run(call(libraryList, { album_id: "not-an-album" }));
  const processing = await run(call(libraryGet, { id: "item-1" }));
  assert.ok(album._tag === "Failure" && album.failure._tag === "NotFound");
  assert.ok(processing._tag === "Success");
  assert.equal(processing.success.width, null);
  assert.equal(processing.success.height, null);
});

// What one google-drive call failure becomes, as a tag and a status.
const driveFailureOf = (code: string) => {
  const failure = driveFailure(
    new CallFailed({
      code,
      functionId: "google-drive::files::list",
      message: code,
    })
  );
  return `${failure._tag}${"status" in failure ? ` ${failure.status}` : ""}`;
};

test("google-drive's call failures: a rule saying no is a refusal, unreadable rules and the rest are Drive away", () => {
  assert.deepEqual(
    [
      "denied",
      "held",
      "FORBIDDEN",
      "invalid_input",
      "rules_unavailable",
      "function_not_found",
      "TIMEOUT",
    ].map(driveFailureOf),
    [
      "ServiceRefused 403",
      "ServiceRefused 403",
      "ServiceRefused 403",
      "ServiceRefused 400",
      "ServiceUnavailable",
      "ServiceUnavailable",
      "ServiceUnavailable",
    ]
  );
});

test("an account the contract cannot name is refused as input, and nothing is sent", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const read = await run(call(libraryGet, { account: "Work", id: "item-1" }));
  const change = await run(
    call(libraryCreateAlbum, { account: "My Account", title: "Trip" })
  );
  const codes = [read, change].map((each) =>
    each._tag === "Failure" && each.failure._tag === "CallFailed"
      ? each.failure.code
      : each._tag
  );
  // The contract's account is connect's own name rule, so none of these reaches a handler.
  assert.deepEqual(codes, ["invalid_input", "invalid_input"]);
  assert.equal(sent.length, 0);
});

test("a change whose answer cannot be read, or that connect did not answer, may have happened", async () => {
  const unreadable = withConnect(functions, ok({ unexpected: true }));
  const made = await unreadable.run(
    call(libraryCreateAlbum, { title: "Trip" })
  );
  const away = withConnect(
    functions,
    new ServiceUnavailable({
      reason: "connect did not answer",
      service: "google-photos-library",
    })
  );
  const asked = await away.run(call(libraryCreateAlbum, { title: "Trip" }));
  const read = await away.run(call(libraryGet, { id: "item-1" }));
  const unreadableRead = await unreadable.run(
    call(libraryGet, { id: "item-1" })
  );
  const tags = [made, asked, read, unreadableRead].map((each) =>
    each._tag === "Failure"
      ? `${each.failure._tag}${each.failure._tag === "BackendFailed" ? ` ${each.failure.code}` : ""}`
      : "Success"
  );
  assert.deepEqual(tags, [
    "OutcomeUnknown",
    "OutcomeUnknown",
    "LibraryUnavailable",
    // A read Google answered with something unreadable: passed on with the code, not "refused".
    "BackendFailed unexpected_answer",
  ]);
});

test("it says it serves photos-backend/2, which the layer asks before calling it", async () => {
  const { run, sent } = withConnect(functions, ok({}));
  const result = await run(call(libraryVersion, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { contract: "photos-backend", version: 2 });
  assert.equal(sent.length, 0);
});

test("a page token the contract's cursor cannot carry is a failure, not a broken page", async () => {
  const { run } = withConnect(
    functions,
    ok({ mediaItems: [item], nextPageToken: 'a "quoted" token' })
  );
  const result = await run(call(libraryList, {}));
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "BackendFailed"
  );
  assert.equal(result.failure.code, "unusable_cursor");
});

test("a change that certainly was not sent did not happen, and the failure says only that", async () => {
  const untaken = withConnect(
    functions,
    new ServiceUnavailable({
      reason: "connect could not take the request, so nothing was sent",
      said: { args: {}, id: "kit.connect-not-asked" },
      service: "google-photos-library",
    })
  );
  const result = await untaken.run(call(libraryCreateAlbum, { title: "Trip" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "LibraryUnavailable");
  assert.match(result.failure.message, /nothing was sent/u);
  assert.doesNotMatch(result.failure.message, /look before/u);
});

test("nor did one for which connect found nobody at Google", async () => {
  const { run } = withConnect(
    functions,
    new ServiceUnavailable({
      not_sent: true,
      reason: "Google Photos did not answer: it could not be reached",
      service: "google-photos-library",
    })
  );
  const result = await run(call(libraryCreateAlbum, { title: "Trip" }));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "LibraryUnavailable");
  assert.doesNotMatch(result.failure.message, /look before/u);
});

test("a failure connect adds later is passed on for a read and may have happened for a change", () => {
  // A tag this worker does not know, as a later connect could send.
  const later = { _tag: "QuotaWaiting", message: "Google asked to wait." };
  const mapped = [false, true].map(
    (write) =>
      Effect.runSync(
        Effect.flip(Effect.fail(later).pipe(asLibrary("album", { write })))
      )._tag
  );
  assert.deepEqual(mapped, ["BackendFailed", "OutcomeUnknown"]);
});

test("Takeout uses a sort Drive's tools accept and passes the question back unchanged", async () => {
  const question = new QuestionOpen({
    number: "q_0123456789abcdef0123456789abcdef",
    service: "Google Drive",
  });
  const asked: (typeof listFiles.input.Type)[] = [];
  const waiting = serve(
    implement(listFiles, (input) => {
      asked.push(input);
      return Effect.fail(question);
    })
  );
  const { run, sent } = withConnect(
    Layer.mergeAll(configured, waiting),
    ok({}),
    { account: { account: "work", agents_use: "tools" } }
  );
  const result = await run(call(listExports, { cursor: "p2" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(result.failure, question);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.account, "work");
  assert.equal(asked[0]?.order, "modified");
  assert.equal(asked[0]?.page_token, "p2");
  assert.deepEqual(sent, []);
});
