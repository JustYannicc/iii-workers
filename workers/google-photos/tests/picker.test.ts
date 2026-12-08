// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of the Picker's answers, in the shapes Google documents. No engine, no connect,
// no Google.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call, serve } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  createSession,
  deleteSession,
  getSession,
  listMedia,
  ServiceRefused,
} from "../src/contracts.ts";
import {
  createSessionLive,
  deleteSessionLive,
  getSessionLive,
  listMediaLive,
  secondsOf,
} from "../src/picker.ts";

const functions = serve(
  createSessionLive,
  getSessionLive,
  deleteSessionLive,
  listMediaLive
);

const waiting = {
  expireTime: "2026-12-08T10:30:00Z",
  id: "4e0c8a2e-1b2d-4c3a-9f00-6f1a2b3c4d5e",
  mediaItemsSet: false,
  pickerUri: "https://photos.google.com/picker/4e0c8a2e",
  pollingConfig: { pollInterval: "5s", timeoutIn: "1799.5s" },
};

await test("starting a session asks for at most the items given and answers the link to pick in", async () => {
  const { run, sent } = withConnect(functions, { body: waiting, status: 200 });
  const result = await run(
    call(createSession, { account: "personal", max_items: 3 })
  );
  assert.deepEqual(sent, [
    {
      account: "personal",
      body: { pickingConfig: { maxItemCount: "3" } },
      method: "POST",
      path: "/v1/sessions",
      service: "google-photos",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    expires_at: "2026-12-08T10:30:00Z",
    id: "4e0c8a2e-1b2d-4c3a-9f00-6f1a2b3c4d5e",
    picked: false,
    picker_link: "https://photos.google.com/picker/4e0c8a2e",
    poll_every_seconds: 5,
    stop_polling_after_seconds: 1799.5,
  });
});

await test("a picked session has no polling advice", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      expireTime: "2026-12-08T10:30:00Z",
      id: "s1",
      mediaItemsSet: true,
      pickerUri: "https://photos.google.com/picker/s1",
    },
    status: 200,
  });
  const result = await run(call(getSession, { id: "s1" }));
  assert.equal(sent[0]?.path, "/v1/sessions/s1");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.picked, true);
  assert.equal(result.success.poll_every_seconds, null);
});

await test("listing what was picked names the session and keeps the fields a caller needs", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      mediaItems: [
        {
          createTime: "2026-07-14T18:02:11Z",
          id: "AF1Qip-photo-1",
          mediaFile: {
            baseUrl: "https://lh3.googleusercontent.com/picked-1",
            filename: "IMG_0001.jpg",
            mediaFileMetadata: {
              cameraMake: "Example",
              height: 3024,
              photoMetadata: { isoEquivalent: 100 },
              width: 4032,
            },
            mimeType: "image/jpeg",
          },
          type: "PHOTO",
        },
        { id: "AF1Qip-video-2", type: "VIDEO" },
      ],
      nextPageToken: "n2",
    },
    status: 200,
  });
  const result = await run(call(listMedia, { limit: 2, session_id: "s1" }));
  assert.deepEqual(sent[0]?.query, { pageSize: "2", sessionId: "s1" });
  assert.equal(sent[0]?.path, "/v1/mediaItems");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    items: [
      {
        base_url: "https://lh3.googleusercontent.com/picked-1",
        created_at: "2026-07-14T18:02:11Z",
        filename: "IMG_0001.jpg",
        height: 3024,
        id: "AF1Qip-photo-1",
        mime_type: "image/jpeg",
        type: "PHOTO",
        width: 4032,
      },
      {
        base_url: null,
        created_at: null,
        filename: null,
        height: null,
        id: "AF1Qip-video-2",
        mime_type: null,
        type: "VIDEO",
        width: null,
      },
    ],
    next_page_token: "n2",
  });
});

await test("listing before the person is done passes Google's reason on", async () => {
  const { run } = withConnect(functions, {
    body: {
      error: {
        code: 400,
        message: "The user has not picked media items yet.",
        status: "FAILED_PRECONDITION",
      },
    },
    status: 400,
  });
  const result = await run(call(listMedia, { session_id: "s1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(
    result.failure.message,
    "Google Photos answered HTTP 400: The user has not picked media items yet."
  );
});

await test("ending a session deletes it", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 200 });
  const result = await run(call(deleteSession, { id: "s1" }));
  assert.equal(sent[0]?.method, "DELETE");
  assert.equal(sent[0]?.path, "/v1/sessions/s1");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { id: "s1" });
});

await test("an id that is not an id never becomes part of the address", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 200 });
  const first = await run(call(getSession, { id: "../mediaItems" }));
  const second = await run(call(listMedia, { session_id: "s1/../x" }));
  assert.deepEqual([first._tag, second._tag], ["Failure", "Failure"]);
  assert.deepEqual(sent, []);
});

await test("Google's durations become seconds, and anything else none", () => {
  assert.equal(secondsOf("5s"), 5);
  assert.equal(secondsOf("0s"), 0);
  assert.equal(secondsOf("0.25s"), 0.25);
  assert.equal(secondsOf("5m"), null);
  assert.equal(secondsOf(undefined), null);
});
