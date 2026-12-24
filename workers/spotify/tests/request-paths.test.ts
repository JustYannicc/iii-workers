// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  addPlaylistItems,
  getPlaylist,
  listPlaylistItems,
  removePlaylistItems,
  reorderPlaylistItems,
  removeFromLibrary,
  replacePlaylistItems,
  updatePlaylist,
} from "../src/contracts.ts";
import { approvedCall, standIn } from "./change.ts";
import { changes } from "./changes.ts";
import { calledSo, page, playlistAnswer } from "./fixtures.ts";

// A playlist id is letters and digits (SpotifyId), so nothing in it needs encoding.
const ID = "37i9dQZF1DXcBWIGoYBM5M";
const TRACK = "spotify:track:4iV5W9uYEdYUVa79Axb7Rh";

const cases: readonly (readonly [
  string,
  Effect.Effect<unknown, unknown, IIIWorker>,
  readonly string[],
])[] = [
  [
    "getting a playlist",
    call(getPlaylist, { account: "personal", id: ID }),
    ["GET /v1/playlists/37i9dQZF1DXcBWIGoYBM5M"],
  ],
  [
    "renaming a playlist",
    call(updatePlaylist, { id: ID, name: "Focus" }),
    [
      "GET /v1/playlists/37i9dQZF1DXcBWIGoYBM5M",
      "PUT /v1/playlists/37i9dQZF1DXcBWIGoYBM5M",
    ],
  ],
  [
    "listing a playlist's items",
    call(listPlaylistItems, { id: ID }),
    [
      "GET /v1/playlists/37i9dQZF1DXcBWIGoYBM5M/items?additional_types=track%2Cepisode",
    ],
  ],
  [
    "listing a playlist's items from an offset",
    call(listPlaylistItems, { id: ID, limit: 10, offset: 20 }),
    [
      "GET /v1/playlists/37i9dQZF1DXcBWIGoYBM5M/items?additional_types=track%2Cepisode&limit=10&offset=20",
    ],
  ],
  [
    "adding items to a playlist",
    call(addPlaylistItems, { id: ID, uris: [TRACK] }),
    ["POST /v1/playlists/37i9dQZF1DXcBWIGoYBM5M/items"],
  ],
  [
    "moving a playlist's items",
    call(reorderPlaylistItems, { id: ID, insert_before: 0, range_start: 3 }),
    ["PUT /v1/playlists/37i9dQZF1DXcBWIGoYBM5M/items"],
  ],
  [
    "replacing a playlist's items",
    approvedCall(replacePlaylistItems, {
      id: ID,
      items_now: 3,
      name_now: `Playlist ${ID}`,
      snapshot_id: "snap1",
      uris: [],
    }),
    [
      "GET /v1/playlists/37i9dQZF1DXcBWIGoYBM5M",
      "PUT /v1/playlists/37i9dQZF1DXcBWIGoYBM5M/items",
    ],
  ],
  [
    "taking things out of the library",
    approvedCall(removeFromLibrary, {
      items: ["track", "album", "show", "episode"].map((kind) => ({
        name_now: `Playlist ${ID}`,
        uri: `spotify:${kind}:4iV5W9uYEdYUVa79Axb7Rh`,
      })),
    }),
    [
      "GET /v1/tracks?ids=4iV5W9uYEdYUVa79Axb7Rh",
      "GET /v1/albums?ids=4iV5W9uYEdYUVa79Axb7Rh",
      "GET /v1/shows?ids=4iV5W9uYEdYUVa79Axb7Rh",
      "GET /v1/episodes?ids=4iV5W9uYEdYUVa79Axb7Rh",
      "DELETE /v1/me/library?uris=spotify%3Atrack%3A4iV5W9uYEdYUVa79Axb7Rh%2Cspotify%3Aalbum%3A4iV5W9uYEdYUVa79Axb7Rh%2Cspotify%3Ashow%3A4iV5W9uYEdYUVa79Axb7Rh%2Cspotify%3Aepisode%3A4iV5W9uYEdYUVa79Axb7Rh",
    ],
  ],
  [
    "removing items from a playlist",
    call(removePlaylistItems, { id: ID, uris: [TRACK] }),
    ["DELETE /v1/playlists/37i9dQZF1DXcBWIGoYBM5M/items"],
  ],
];

const answerTo = (sent: Sent) => {
  if (sent.path.endsWith("/items")) {
    return { ...page([]), snapshot_id: "snap1" };
  }
  return sent.query?.ids === undefined
    ? playlistAnswer(ID)
    : calledSo(sent, () => `Playlist ${ID}`);
};

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = standIn((asked) => ({
      body: answerTo(asked),
      status: 200,
    }));
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

for (const one of changes) {
  test(`${one.name} sends ${one.expected.paths.join(", ")}`, async () => {
    const { sent } = await one.approved();
    assert.deepEqual(sent.map(wentTo), one.expected.paths);
  });
}
