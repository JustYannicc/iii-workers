// One photo as a picture: picked, and of the library behind photos. connect stands in for Google,
// and a stand-in for iii's image-resize; every picture is made up.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Layer } from "effect";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { bytesOf, imageResize, madeJpeg, segment } from "photos/testing";
import { test } from "vitest";

import { libraryView, viewMedia } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { library, service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const origin = "https://lh3.googleusercontent.com";
const PLACED = madeJpeg({ more: segment(0xe1, "Exif\0\0made up") });
const SMALL = madeJpeg({ height: 512 });

const served = functions.pipe(
  Layer.provide(
    settings.of({
      batchConcurrency: 1,
      exportBucket: "copies",
      exportEntryMaxMegabytes: 64,
    })
  )
);

const file = (body: Buffer, more: Partial<Answer> = {}) => ({
  body: body.toString("base64"),
  content_type: "image/jpeg",
  status: 200,
  ...more,
});

const look = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  described: typeof service.service,
  answer: (request: Sent) => Answer | ConnectFailure
) => {
  const events: unknown[] = [];
  const { asked, worker } = imageResize(SMALL);
  const { run, sent } = withConnect(
    Layer.merge(served, serve(worker)),
    answer,
    {
      account: { account: "primary" },
      onEvent: (event) => {
        events.push(event);
      },
      service: described,
    }
  );
  const result = await run(effect);
  // Neither Google's address of the photo, its name nor its bytes are on record.
  const recorded = JSON.stringify(events);
  for (const secret of [
    "opaque_01-2",
    "private.jpg",
    SMALL.toString("base64"),
    PLACED.toString("base64"),
  ]) {
    assert.ok(!recorded.includes(secret), secret.slice(0, 20));
  }
  return { asked, result, sent };
};

const picked = { id: "A-1", session_id: "selection" };
const selection = (type = "PHOTO") => ({
  body: {
    mediaItems: [
      {
        id: picked.id,
        mediaFile: {
          baseUrl: `${origin}/ppa/opaque_01-2`,
          filename: "private.jpg",
          mimeType: type === "PHOTO" ? "image/jpeg" : "video/mp4",
        },
        type,
      },
    ],
  },
  status: 200,
});

test("a picked photo comes scaled from Google and leaves written anew, without its place", async () => {
  const { asked, result, sent } = await look(
    call(viewMedia, picked),
    service.service,
    (request) => (request.media ? file(PLACED) : selection())
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(bytesOf(result.success), SMALL);
  assert.deepEqual(
    asked.map(({ bytes }) => bytes),
    [PLACED]
  );
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/mediaItems?pageSize=100&sessionId=selection",
    "GET /ppa/opaque_01-2=w1024-h1024",
  ]);
});

test.for([
  ["a picked video", "VIDEO", file(PLACED)],
  [
    "a web page named a JPEG",
    "PHOTO",
    file(Buffer.from("<html>sign in</html>".repeat(5))),
  ],
  ["a web page", "PHOTO", file(PLACED, { content_type: "text/html" })],
  ["a file changed on the way", "PHOTO", file(PLACED, { blanked: true })],
] as const)("%s shows nothing", async ([, type, answer]) => {
  const { asked, result } = await look(
    call(viewMedia, picked),
    service.service,
    (request) => (request.media ? answer : selection(type))
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(asked, []);
});

const item = (video = false) => ({
  body: {
    baseUrl: `${origin}/lr/opaque_01-2`,
    filename: "private.jpg",
    id: "L-1",
    mediaMetadata: video ? { video: { status: "READY" } } : { photo: {} },
    mimeType: video ? "video/mp4" : "image/jpeg",
  },
  status: 200,
});

test("a photo of the library is shown to the layer the same way", async () => {
  const { result, sent } = await look(
    call(libraryView, { id: "L-1" }),
    library.service,
    (request) => (request.media ? file(PLACED) : item())
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(bytesOf(result.success), SMALL);
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/mediaItems/L-1",
    "GET /lr/opaque_01-2=w1024-h1024",
  ]);
});

test("the library says which photo is missing, and that a video is not shown", async () => {
  const missing = await look(
    call(libraryView, { id: "L-1" }),
    library.service,
    () => ({ body: {}, status: 404 })
  );
  assert.ok(missing.result._tag === "Failure");
  assert.equal(missing.result.failure._tag, "NotFound");
  const video = await look(
    call(libraryView, { id: "L-1" }),
    library.service,
    () => item(true)
  );
  assert.ok(video.result._tag === "Failure");
  assert.equal(video.result.failure._tag, "LibraryRefused");
  assert.match(video.result.failure.message, /video/u);
});
