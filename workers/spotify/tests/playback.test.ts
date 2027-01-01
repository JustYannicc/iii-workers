// Devices, playback and the queue with a stand-in for connect. Spotify answers a command with
// 204 and no body, which connect passes on as null.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  addToQueue,
  getPlayback,
  getQueue,
  listDevices,
  next,
  pause,
  play,
  repeat,
  ServiceRefused,
  shuffle,
  transfer,
  volume,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { device, episode, track } from "./fixtures.ts";

const ACCEPTED = { accepted: true };
const done = { body: null, status: 204 };

test("devices are listed with the fields a caller needs to pick one", async () => {
  const { run, sent } = withConnect(functions, {
    body: { devices: [device, { ...device, id: null, is_active: false }] },
    status: 200,
  });
  const result = await run(call(listDevices, {}));
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.path, "/v1/me/player/devices");
  assert.deepEqual(
    result.success.devices.map((d) => d.id),
    ["d1", null]
  );
  assert.ok(!("is_private_session" in (result.success.devices[0] ?? {})));
});

test("nothing playing anywhere is playback null, not a failure", async () => {
  const { run } = withConnect(functions, done);
  const result = await run(call(getPlayback, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { playback: null });
});

test("playback says what plays, where, and how", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      actions: { disallows: {} },
      context: { type: "playlist", uri: "spotify:playlist:p1" },
      currently_playing_type: "track",
      device,
      is_playing: true,
      item: track("t1"),
      progress_ms: 1000,
      repeat_state: "off",
      shuffle_state: true,
      timestamp: 1,
    },
    status: 200,
  });
  const result = await run(call(getPlayback, { account: "personal" }));
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.query?.additional_types, "track,episode");
  assert.deepEqual(result.success.playback, {
    context: { type: "playlist", uri: "spotify:playlist:p1" },
    device: {
      id: "d1",
      is_active: true,
      is_restricted: false,
      name: "Office",
      supports_volume: true,
      type: "Speaker",
      volume_percent: 40,
    },
    is_playing: true,
    item: result.success.playback?.item ?? null,
    progress_ms: 1000,
    repeat: "off",
    shuffle: true,
  });
  assert.equal(result.success.playback?.item?.uri, "spotify:track:t1");
});

test("playing a playlist from its link sends its URI, where to start, and the device", async () => {
  const { run, sent } = withConnect(functions, done);
  const result = await run(
    call(play, {
      context_uri: "https://open.spotify.com/playlist/p1?si=x",
      device_id: "d1",
      offset: { position: 4 },
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, ACCEPTED);
  assert.deepEqual(sent[0], {
    body: { context_uri: "spotify:playlist:p1", offset: { position: 4 } },
    method: "PUT",
    path: "/v1/me/player/play",
    query: { device_id: "d1" },
    service: "spotify",
  });
});

test("one track plays as a list of one; resuming sends no body", async () => {
  const { run, sent } = withConnect(functions, done);
  await run(call(play, { uris: ["spotify:track:t1"] }));
  await run(call(play, {}));
  assert.deepEqual(sent[0]?.body, { uris: ["spotify:track:t1"] });
  assert.ok(!("body" in (sent[1] ?? {})));
  assert.deepEqual(sent[1]?.query, {});
});

test("a context and a list of tracks at once is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, done);
  const result = await run(
    call(play, {
      context_uri: "spotify:album:al1",
      uris: ["spotify:track:t1"],
    })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("the small commands each send their one request", async () => {
  const { run, sent } = withConnect(functions, done);
  await run(call(pause, {}));
  await run(call(next, { device_id: "d1" }));
  await run(call(shuffle, { on: true }));
  await run(call(repeat, { mode: "context" }));
  await run(call(volume, { device_id: "d1", percent: 75 }));
  await run(call(transfer, { device_id: "d2", play: true }));
  await run(call(addToQueue, { uri: "https://open.spotify.com/track/t9" }));
  assert.deepEqual(
    sent.map(({ body, method, path, query }) => ({
      body,
      method,
      path,
      query,
    })),
    [
      {
        body: undefined,
        method: "PUT",
        path: "/v1/me/player/pause",
        query: {},
      },
      {
        body: undefined,
        method: "POST",
        path: "/v1/me/player/next",
        query: { device_id: "d1" },
      },
      {
        body: undefined,
        method: "PUT",
        path: "/v1/me/player/shuffle",
        query: { state: "true" },
      },
      {
        body: undefined,
        method: "PUT",
        path: "/v1/me/player/repeat",
        query: { state: "context" },
      },
      {
        body: undefined,
        method: "PUT",
        path: "/v1/me/player/volume",
        query: { device_id: "d1", volume_percent: "75" },
      },
      {
        body: { device_ids: ["d2"], play: true },
        method: "PUT",
        path: "/v1/me/player",
        query: undefined,
      },
      {
        body: undefined,
        method: "POST",
        path: "/v1/me/player/queue",
        query: { uri: "spotify:track:t9" },
      },
    ]
  );
});

test("a volume outside 0 to 100 is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, done);
  const result = await run(call(volume, { percent: 101 }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("no active device reaches the caller as a refusal with its status", async () => {
  const { run } = withConnect(functions, {
    body: {
      error: {
        message: "Player command failed: No active device found",
        reason: "NO_ACTIVE_DEVICE",
        status: 404,
      },
    },
    status: 404,
  });
  const result = await run(call(pause, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "No active device" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("No active device"));
});

test("the queue keeps tracks and episodes in order and reports the original positions of gaps", async () => {
  const { run } = withConnect(functions, {
    body: {
      currently_playing: track("t1"),
      queue: [null, track("t2"), null, null, episode, null],
    },
    status: 200,
  });
  const result = await run(call(getQueue, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.queue.map((item) => item.uri),
    ["spotify:track:t2", "spotify:episode:e1"]
  );
  assert.equal(result.success.currently_playing?.uri, "spotify:track:t1");
  assert.equal(result.success.left_out, 4);
  assert.deepEqual(result.success.missing_positions, [0, 2, 3, 5]);
});

test("nothing playing adds no gap to a complete queue", async () => {
  const { run } = withConnect(functions, {
    body: { currently_playing: null, queue: [episode] },
    status: 200,
  });
  const result = await run(call(getQueue, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.currently_playing, null);
  assert.equal(result.success.left_out, 0);
  assert.deepEqual(result.success.missing_positions, []);
  assert.equal(result.success.queue.length, 1);
});

test("a playlist where a track belongs, or a track where a context belongs, is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, done);
  const queued = await run(call(addToQueue, { uri: "spotify:playlist:p1" }));
  const started = await run(call(play, { context_uri: "spotify:track:t1" }));
  assert.equal(queued._tag, "Failure");
  assert.equal(started._tag, "Failure");
  assert.deepEqual(sent, []);
});
