import assert from "node:assert/strict";

import { AnswerTooLarge } from "connect/contracts";
import { wentTo, withConnect } from "connect/testing";
import type { Answer, ConnectFailure, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import { downloadMedia } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { library, service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { storageAt } from "./storage.ts";

const origin = "https://lh3.googleusercontent.com";
const secretPart = "opaque_01-2";
const picked = {
  source: "picked",
  id: "A-1",
  session_id: "selection",
  type: "PHOTO",
} as const;
const video = {
  source: "library",
  id: "V-2",
  type: "VIDEO",
  account: "second",
} as const;
const bytes = Buffer.from([255, 0, 1, 2]);
const file = {
  body: bytes.toString("base64"),
  content_type: "image/jpeg",
  status: 200,
};
const page = (baseUrl = `${origin}/ppa/${secretPart}`) => ({
  body: {
    mediaItems: [
      {
        id: picked.id,
        type: "PHOTO",
        mediaFile: { baseUrl, filename: "private.jpg", mimeType: "image/jpeg" },
      },
    ],
  },
  status: 200,
});
const item = {
  id: video.id,
  baseUrl: `${origin}/lr/${secretPart}`,
  mediaMetadata: { video: { status: "READY" } },
  mimeType: "video/mp4",
};

const stored = functions.pipe(
  Layer.provide(
    settings.of({
      batchConcurrency: 1,
      exportBucket: "copies",
      exportEntryMaxMegabytes: 64,
    })
  )
);

const exercise = async (
  input: typeof downloadMedia.input.Type,
  answer: (request: Sent) => Answer | ConnectFailure,
  status = 200
) => {
  const storage = await storageAt(status);
  const events: unknown[] = [];
  const { run, sent } = withConnect(
    Layer.merge(stored, storage.layer),
    answer,
    {
      account: { account: "primary" },
      service: input.source === "picked" ? service.service : library.service,
      onEvent: (event) => {
        events.push(event);
      },
    }
  );
  const result = await run(call(downloadMedia, input));
  assert.doesNotMatch(
    JSON.stringify({ result, events, signed: storage.signed }),
    /opaque_01-2|private\.jpg|lh3\.googleusercontent\.com/u
  );
  return { events, result, sent, ...storage };
};

test("an item in which connect changed something is not stored", async () => {
  const { events, result, uploads } = await exercise(picked, (request) =>
    request.media ? { ...file, blanked: true } : page()
  );
  assert.ok(result._tag === "Failure");
  assert.match(String(result.failure), /nothing was stored/u);
  assert.deepEqual(uploads, []);
  await Effect.runPromise(
    waitFor("what the wide event says of the file", () =>
      JSON.stringify(events).includes('"file_changed":true')
    )
  );
});

test("the selected item on the next page is downloaded through Picker with the same default account", async () => {
  const { result, sent, signed, uploads } = await exercise(
    picked,
    (request) => {
      if (request.media) {
        return file;
      }
      return request.query?.pageToken === undefined
        ? {
            body: {
              mediaItems: [{ id: "other", type: "PHOTO" }],
              nextPageToken: "next",
            },
            status: 200,
          }
        : page();
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/mediaItems?pageSize=100&sessionId=selection",
    "GET /v1/mediaItems?pageSize=100&pageToken=next&sessionId=selection",
    "GET /ppa/opaque_01-2=d",
  ]);
  assert.ok(
    sent.every(
      (request) =>
        request.account === "primary" && request.service === "google-photos"
    )
  );
  assert.deepEqual(sent[2]?.media, { origin });
  assert.equal(sent[2]?.answer, "base64");
  const { key } = result.success;
  assert.match(key, /^media\/[a-f0-9-]{36}$/u);
  assert.deepEqual(result.success, {
    bucket: "copies",
    bytes: bytes.length,
    key,
    content_type: "image/jpeg",
  });
  assert.deepEqual(signed, [
    {
      bucket: "copies",
      key,
      content_type: "image/jpeg",
      method: "PUT",
      expires_in_seconds: 3600,
    },
  ]);
  assert.deepEqual(uploads, [
    {
      body: bytes,
      type: "image/jpeg",
      method: "PUT",
      path: `/copies/${encodeURIComponent(key)}`,
    },
  ]);
});

test("a Library video uses the Library service for both reads and stores the video", async () => {
  const { result, sent, uploads } = await exercise(video, (request) =>
    request.media
      ? { ...file, content_type: "video/mp4" }
      : { body: item, status: 200 }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/mediaItems/V-2",
    "GET /lr/opaque_01-2=dv",
  ]);
  assert.ok(
    sent.every(
      (request) =>
        request.account === "second" &&
        request.service === "google-photos-library"
    )
  );
  assert.deepEqual(sent[1]?.media, { origin });
  assert.equal(uploads[0]?.type, "video/mp4");
});

test.for([
  [{ width: 300 }, "w300"],
  [{ height: 250 }, "h250"],
  [{ width: 300, height: 250 }, "w300-h250"],
] as const)(
  "a photo preview carries only the dimensions requested (%#)",
  async ([size, suffix]) => {
    const { result, sent } = await exercise({ ...picked, ...size }, (request) =>
      request.media ? file : page()
    );
    assert.equal(result._tag, "Success");
    assert.equal(sent[1]?.path, `/ppa/${secretPart}=${suffix}`);
  }
);

test.for([
  { ...picked, id: "" },
  { ...picked, session_id: "" },
  { id: "A-1", source: "picked", type: "PHOTO" },
  { ...video, session_id: "selection" },
  { ...video, width: 400 },
  { ...picked, height: 0 },
] as const)(
  "invalid ids, ambiguous sources and video dimensions fail before any request (%#)",
  async (input) => {
    const { result, sent, signed } = await exercise(input, () => page());
    assert.equal(result._tag, "Failure");
    assert.deepEqual(sent, []);
    assert.deepEqual(signed, []);
  }
);

test.for([false, true])(
  "missing selections and repeated page tokens stop before the media request (%#)",
  async (more) => {
    const { result, sent, signed } = await exercise(picked, () => ({
      status: 200,
      body: more ? { nextPageToken: "repeat" } : {},
    }));
    assert.ok(result._tag === "Failure");
    assert.equal(
      result.failure._tag,
      more ? "UnexpectedAnswer" : "MediaUnavailable"
    );
    assert.equal(sent.length, more ? 2 : 1);
    assert.deepEqual(signed, []);
  }
);

test.for([
  "",
  "https://other.example.com/ppa/value",
  `${origin}/lr/value`,
  `${origin}/ppa/`,
  `${origin}/ppa/../value`,
  `${origin}/ppa/value?size=1`,
  `${origin}/ppa/value#part`,
  `${origin}/ppa/value=d`,
])(
  "an item must supply its own media address without parameters (%#)",
  async (base) => {
    const { result, sent, signed } = await exercise(picked, () => page(base));
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "UnexpectedAnswer"
    );
    assert.equal(sent.length, 1);
    assert.deepEqual(signed, []);
  }
);

test.for([
  { ...item, id: "other" },
  { ...item, mediaMetadata: { photo: {} } },
  { ...item, baseUrl: "" },
  { ...item, mediaMetadata: { video: { status: "PROCESSING" } } },
])(
  "a different Library item, wrong type or missing video URL never starts a download (%#)",
  async (body) => {
    const { result, sent, signed } = await exercise(video, () => ({
      status: 200,
      body,
    }));
    assert.equal(result._tag, "Failure");
    assert.equal(sent.length, 1);
    assert.deepEqual(signed, []);
  }
);

test.for([
  [{ ...file, body: "" }, "UnexpectedAnswer"],
  [{ ...file, body: "bad data" }, "UnexpectedAnswer"],
  [{ ...file, content_type: "text/html" }, "UnexpectedAnswer"],
  [{ ...file, content_type: "video/mp4" }, "UnexpectedAnswer"],
  [{ ...file, status: 302 }, "ServiceRefused"],
  [{ ...file, status: 403 }, "ServiceRefused"],
  [
    new AnswerTooLarge({ bytes: 11, most: 10, service: service.id }),
    "AnswerTooLarge",
  ],
] as const)(
  "only media bytes reach storage, and Connect failures survive (%#)",
  async ([reply, failure]) => {
    const { result, signed } = await exercise(picked, (request) =>
      request.media ? reply : page()
    );
    assert.ok(result._tag === "Failure", JSON.stringify(result));
    assert.equal(result.failure._tag, failure);
    assert.deepEqual(signed, []);
  }
);

test("Picker videos require a ready file and use the video download parameter", async () => {
  const input = { ...picked, type: "VIDEO" } as const;
  const selection = (processingStatus: string) => ({
    status: 200,
    body: {
      mediaItems: [
        {
          id: input.id,
          type: "VIDEO",
          mediaFile: {
            baseUrl: `${origin}/ppa/${secretPart}`,
            mimeType: "video/mp4",
            mediaFileMetadata: { videoMetadata: { processingStatus } },
          },
        },
      ],
    },
  });
  const waiting = await exercise(input, () => selection("PROCESSING"));
  assert.ok(
    waiting.result._tag === "Failure" &&
      waiting.result.failure._tag === "MediaUnavailable"
  );
  assert.equal(waiting.result.failure.why, "not_ready");
  assert.equal(waiting.sent.length, 1);
  const ready = await exercise(input, (request) =>
    request.media
      ? { ...file, content_type: "application/octet-stream" }
      : selection("READY")
  );
  assert.ok(ready.result._tag === "Success");
  assert.equal(ready.result.success.content_type, "video/mp4");
  assert.equal(ready.sent[1]?.path, `/ppa/${secretPart}=dv`);
});

test.for([307, 403, 503])(
  "a failed or redirected storage upload never returns a file or resends the bytes (%#)",
  async (status) => {
    const { result, uploads } = await exercise(
      picked,
      (request) => (request.media ? file : page()),
      status
    );
    assert.ok(result._tag === "Failure");
    assert.equal(
      result.failure._tag,
      status === 503 ? "ServiceUnavailable" : "ServiceRefused"
    );
    assert.equal(uploads.length, 1);
  }
);
