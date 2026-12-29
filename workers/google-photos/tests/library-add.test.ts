import assert from "node:assert/strict";

import "iii-effect/private";
import { ServiceUnavailable, SignInRequired } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import { getObject } from "iii-effect-adapters/storage";
import { test } from "vitest";

import { libraryAdd } from "../src/contracts.ts";
import { addLive } from "../src/library-backend.ts";
import { library, service } from "../src/service.ts";

const file = {
  base64: Buffer.from([255, 216, 255, 0, 128, 1]).toString("base64"),
  content_type: "image/jpeg",
};
const input = { file, filename: "private-name.jpg" };
const token = "synthetic+upload/handle=";
const uploaded = { body: token, status: 200 };
const mediaItem = {
  baseUrl: "https://lh3.googleusercontent.com/private-base",
  filename: input.filename,
  id: "created-1",
  mediaMetadata: { photo: {}, width: "640", height: "480" },
  mimeType: "image/jpeg",
};
const created = {
  mediaItem,
  status: { message: "Success" },
  uploadToken: token,
};
const batch = (...results: Answer["body"][]) => ({
  body: { newMediaItemResults: results },
  status: 200,
});

const exercise = async (
  args: typeof libraryAdd.input.Type,
  answer: (request: Sent) => Answer | ConnectFailure,
  functions = serve(addLive)
) => {
  const events: string[] = [];
  const { readingPosts, run, sent } = withConnect(functions, answer, {
    account: { account: "primary" },
    service: library.service,
    onEvent: (event) => {
      events.push(JSON.stringify(event));
    },
  });
  const result = await run(call(libraryAdd, args));
  assert.ok(events.length > 0);
  const visible = JSON.stringify({ result, events });
  assert.ok(!visible.includes(token) && !visible.includes(file.base64));
  assert.doesNotMatch(visible, /private-base|private-message|private-key/u);
  assert.doesNotMatch(events.join(" "), /private-name|private-caption/u);
  return { readingPosts, result, sent };
};

test("the upload of the bytes alone tells connect that it changes nothing to look for", async () => {
  const { readingPosts, result } = await exercise(input, (request) =>
    request.path === "/v1/uploads" ? uploaded : batch(created)
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  // Without an answer, the item batchCreate makes may be there.
  assert.deepEqual(readingPosts, ["/v1/uploads"]);
});

test("an add sends the exact bytes then creates one item on the selected Library account", async () => {
  const { result, sent } = await exercise(
    {
      ...input,
      account: "second",
      description: "private-caption",
    },
    (request) => (request.path === "/v1/uploads" ? uploaded : batch(created))
  );
  assert.equal(result._tag, "Success", JSON.stringify(result));
  const common = {
    account: "second",
    method: "POST",
    secret: true,
    service: "google-photos-library",
  };
  assert.deepEqual(sent, [
    {
      ...common,
      path: "/v1/uploads",
      body_base64: file.base64,
      content_type: "application/octet-stream",
      headers: {
        "x-goog-upload-content-type": "image/jpeg",
        "x-goog-upload-protocol": "raw",
      },
    },
    {
      ...common,
      path: "/v1/mediaItems:batchCreate",
      body: {
        newMediaItems: [
          {
            description: "private-caption",
            simpleMediaItem: { fileName: input.filename, uploadToken: token },
          },
        ],
      },
    },
  ]);
  assert.deepEqual(result.success, {
    id: mediaItem.id,
    filename: input.filename,
    description: null,
    height: 480,
    width: 640,
    link: null,
    mime_type: "image/jpeg",
    taken_at: null,
    type: "PHOTO",
  });
});

test("only the Library declares the two upload headers", () => {
  assert.deepEqual(library.service.api.send_headers, [
    "x-goog-upload-content-type",
    "x-goog-upload-protocol",
  ]);
  assert.equal(service.service.api.send_headers, undefined);
  assert.equal(service.service.api.secret_answers, undefined);
  assert.deepEqual(library.service.api.media_origins, [
    "https://lh3.googleusercontent.com",
  ]);
  assert.equal(
    library.service.api.base_url,
    "https://photoslibrary.googleapis.com"
  );
});

const object = { bucket: "media", key: "private-key" };
const video = {
  body_base64: file.base64,
  content_type: "video/mp4",
  offset: 0,
  length: 6,
  size: 6,
};
const withObject = (stored: typeof video) =>
  Layer.merge(
    serve(addLive),
    serve(
      implement(getObject, (asked) => {
        assert.deepEqual(asked, object);
        return Effect.succeed({ ...stored, etag: "e1" });
      })
    )
  );

test("a storage video pins the default, uses storage's type and omits absent fields", async () => {
  const { result, sent } = await exercise(
    { file: object, filename: "film.mp4" },
    (request) =>
      request.path === "/v1/uploads"
        ? uploaded
        : batch({
            ...created,
            mediaItem: {
              id: "video",
              mediaMetadata: { video: {}, width: "0" },
            },
            status: { code: 0 },
          }),
    withObject(video)
  );
  assert.equal(result._tag, "Success");
  assert.equal(result.success.type, "VIDEO");
  assert.equal(result.success.width, null);
  assert.deepEqual(
    sent.map((request) => request.account),
    ["primary", "primary"]
  );
  assert.equal(sent[0]?.body_base64, video.body_base64);
  assert.equal(sent[0]?.headers?.["x-goog-upload-content-type"], "video/mp4");
  assert.deepEqual(sent[1]?.body, {
    newMediaItems: [
      { simpleMediaItem: { fileName: "film.mp4", uploadToken: token } },
    ],
  });
});

test("missing storage never sends bytes or reveals the object key", async () => {
  const { result, sent } = await exercise(
    { ...input, file: object },
    () => uploaded
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "BackendFailed"
  );
  assert.equal(result.failure.code, "storage_read_failed");
  assert.deepEqual(sent, []);
});

test("the base64 character limit can hold two extra bytes beyond 10 MiB", async () => {
  const oversized = { ...file, base64: "A".repeat(13_981_016) };
  const { result, sent } = await exercise(
    { ...input, file: oversized },
    () => uploaded
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "LibraryRefused"
  );
  assert.deepEqual(sent, []);
});

test.each([
  { ...video, content_type: "text/plain" },
  { ...video, content_type: "video/mp4\r\nextra: value" },
  { ...video, offset: 1 },
  { ...video, size: 7 },
  { ...video, size: 7, length: 7 },
  { ...video, body_base64: "" },
])("invalid storage media never reaches Google (%#)", async (stored) => {
  const { result, sent } = await exercise(
    { ...input, file: object },
    () => uploaded,
    withObject(stored)
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "LibraryRefused"
  );
  assert.deepEqual(sent, []);
});

test.each([
  { taken_at: "2026-02-01T00:00:00Z" },
  { location: { latitude: 0, longitude: 0 } },
])(
  "unsupported capture metadata refuses before reading storage or uploading (%#)",
  async (metadata) => {
    const { result, sent } = await exercise(
      { ...input, ...metadata, file: object },
      () => uploaded
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "NotOffered"
    );
    assert.equal(result.failure.why, "not_in_api");
    assert.deepEqual(sent, []);
  }
);

test.each([
  { filename: "f".repeat(256) },
  { filename: "   " },
  { description: "d".repeat(1000) },
  { file: { ...file, base64: "Zg==?" } },
  { file: { ...file, base64: "Zh==" } },
  { file: { ...file, base64: "AA==", content_type: "image/+" } },
])(
  "malformed media or invalid text stops before upload (%#)",
  async (fields) => {
    const { result, sent } = await exercise(
      { ...input, ...fields },
      () => uploaded
    );
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "LibraryRefused"
    );
    assert.deepEqual(sent, []);
  }
);

test.each([null, "", " ", "bad\nvalue", "<html>", { uploadToken: token }])(
  "a malformed upload answer never reaches batchCreate (%#)",
  async (body) => {
    const { result, sent } = await exercise(input, () => ({
      body,
      status: 200,
    }));
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "BackendFailed"
    );
    assert.equal(sent.length, 1);
  }
);

const failure = (code: number) => ({
  uploadToken: token,
  status: { code, message: "private-message" },
});
const unavailable = new ServiceUnavailable({
  service: library.id,
  reason: "no answer",
});
const error = (status: number) => ({
  body: { error: { message: "private-message" } },
  status,
});

test.each([
  [batch(), "OutcomeUnknown"],
  [batch(created, failure(3)), "OutcomeUnknown"],
  [batch({ ...created, uploadToken: "different" }), "OutcomeUnknown"],
  [batch({ ...created, mediaItem: { id: "bad/id" } }), "OutcomeUnknown"],
  [batch({ mediaItem, uploadToken: token }), "OutcomeUnknown"],
  [batch({ ...created, status: { code: 3 } }), "OutcomeUnknown"],
  [batch({ uploadToken: token, status: {} }), "OutcomeUnknown"],
  [batch(failure(13)), "OutcomeUnknown"],
  [batch(failure(8)), "LibraryUnavailable"],
  [{ ...batch(failure(3)), status: 207 }, "LibraryRefused"],
  [batch(failure(7)), "LibraryRefused"],
  [error(403), "LibraryRefused"],
  [error(429), "LibraryUnavailable"],
  [error(503), "OutcomeUnknown"],
  [unavailable, "OutcomeUnknown"],
] as const)(
  "a create failure is classified without resending (%#)",
  async (reply, expected) => {
    const { result, sent } = await exercise(input, (request) =>
      request.path === "/v1/uploads" ? uploaded : reply
    );
    assert.equal(result._tag, "Failure");
    assert.equal(result.failure._tag, expected);
    assert.equal(sent.length, 2);
  }
);

test.each([
  [error(403), "LibraryRefused"],
  [error(503), "LibraryUnavailable"],
  [unavailable, "LibraryUnavailable"],
  [
    new SignInRequired({
      account: "primary",
      service: library.id,
      reason: "signed out",
      sign_in_url: "https://example.com/sign-in",
    }),
    "NeedsPerson",
  ],
] as const)(
  "upload failure stops before the library can change (%#)",
  async (reply, expected) => {
    const { result, sent } = await exercise(input, () => reply);
    assert.equal(result._tag, "Failure");
    assert.equal(result.failure._tag, expected);
    assert.equal(sent.length, 1);
  }
);
