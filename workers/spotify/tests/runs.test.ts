// The changes that run without asking, since they can be taken back: what goes to Spotify, what
// comes back, and what is refused because it changes who can open a playlist, which another function
// asks about. No engine, no gate, no Spotify.
import assert from "node:assert/strict";

import { refusedWith, wentTo, withConnect } from "connect/testing";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  AsksFirst,
  createPlaylist,
  followArtist,
  unfollowArtist,
  updatePlaylist,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { playlistAnswer } from "./fixtures.ts";

const ARTIST = "0TnOYISbd1XYRBk9myaseg";
const PLAYLIST = "37i9dQZF1DXcBWIGoYBM5M";
const account = "personal";
const artist = { account, id: ARTIST };
const playlist = { account, id: PLAYLIST };

for (const [name, effect, path, body, answer] of [
  [
    "following an artist",
    call(followArtist, artist),
    `PUT /v1/me/library?uris=spotify%3Aartist%3A${ARTIST}`,
    undefined,
    { id: ARTIST },
  ],
  [
    "unfollowing an artist",
    call(unfollowArtist, artist),
    `DELETE /v1/me/library?uris=spotify%3Aartist%3A${ARTIST}`,
    undefined,
    { id: ARTIST },
  ],
] as const) {
  test(`${name} goes out alone, without asking`, async () => {
    // Spotify answers each with nothing.
    const { run, sent } = withConnect(functions, { body: null, status: 200 });
    const result = await run(effect);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, answer);
    assert.deepEqual(sent.map(wentTo), [path]);
    assert.deepEqual(sent[0]?.body, body);
    assert.equal(sent[0]?.account, account);
  });

  test(`${name}: Spotify's refusal comes back without its words`, async () => {
    const { run } = withConnect(functions, {
      body: { error: "words of the service" },
      status: 403,
    });
    const result = await run(effect);
    assert.ok(result._tag === "Failure");
    assert.deepEqual(refusedWith(result.failure), {
      code: "other",
      status: 403,
    });
    assert.ok(!JSON.stringify(result.failure).includes("words of the service"));
  });
}

const asking: readonly (readonly [
  name: string,
  effect: Effect.Effect<unknown, { readonly _tag: string }, IIIWorker>,
])[] = [
  [
    "making a public playlist",
    call(createPlaylist, { account, name: "Focus", public: true }),
  ],
  [
    "making a collaborative playlist",
    call(createPlaylist, { account, collaborative: true, name: "Focus" }),
  ],
  [
    "making a playlist public while renaming it",
    call(updatePlaylist, { ...playlist, name: "Focus", public: true }),
  ],
  [
    "letting others change a playlist",
    call(updatePlaylist, { ...playlist, collaborative: true }),
  ],
  [
    "making a playlist private",
    call(updatePlaylist, { ...playlist, public: false }),
  ],
  [
    "no longer letting others change a playlist",
    call(updatePlaylist, { ...playlist, collaborative: false }),
  ],
];

for (const [name, effect] of asking) {
  test(`${name} is left to the function that asks, and nothing is sent`, async () => {
    const { run, sent } = withConnect(functions, {
      body: playlistAnswer(PLAYLIST),
      status: 200,
    });
    const result = await run(effect);
    assert.ok(result._tag === "Failure" && result.failure instanceof AsksFirst);
    const { function_id, message } = result.failure;
    assert.equal(function_id, "spotify::playlists::set-access");
    assert.ok(message.includes(function_id) && !message.includes("Focus"));
    assert.deepEqual(sent, []);
  });
}

test("a playlist change that names nothing is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: null, status: 200 });
  const result = await run(call(updatePlaylist, playlist));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});

for (const [what, words, before] of [
  ["a name", { name: "New name" }, { name: "Old name" }],
  ["a description", { description: "New" }, { description: "Old" }],
  [
    "both",
    { description: "New", name: "New name" },
    { description: "Old", name: "Old name" },
  ],
] as const) {
  test(`replacing ${what} hands back the old words, and no others`, async () => {
    const { run, sent } = withConnect(functions, ({ method }) => ({
      body:
        method === "GET"
          ? {
              ...playlistAnswer(PLAYLIST),
              description: "Old",
              name: "Old name",
            }
          : null,
      status: 200,
    }));
    const result = await run(call(updatePlaylist, { ...playlist, ...words }));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, { before, id: PLAYLIST });
    assert.deepEqual(sent.map(wentTo), [
      `GET /v1/playlists/${PLAYLIST}`,
      `PUT /v1/playlists/${PLAYLIST}`,
    ]);
    assert.deepEqual(sent[1]?.body, words);
  });
}

test("nothing is replaced when the old words cannot be read", async () => {
  const { run, sent } = withConnect(functions, { body: null, status: 500 });
  const result = await run(call(updatePlaylist, { ...playlist, name: "New" }));
  assert.ok(result._tag === "Failure");
  assert.ok(sent.every(({ method }) => method === "GET"));
});
