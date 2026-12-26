// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no Spotify.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "spotify::artists::follow": {
          id: "i1",
        },
        "spotify::artists::unfollow": {
          id: "i1",
        },
        "spotify::library::remove": {
          items: [
            {
              name_now: "Hello",
              uri: "spotify:track:4iV5W9uYEdYUVa79Axb7Rh",
            },
          ],
        },
        "spotify::library::save": {
          uris: ["spotify:track:4iV5W9uYEdYUVa79Axb7Rh"],
        },
        "spotify::playback::next": {},
        "spotify::playback::pause": {},
        "spotify::playback::play": {},
        "spotify::playback::previous": {},
        "spotify::playback::repeat": {
          mode: "off",
        },
        "spotify::playback::seek": {
          position_ms: 0,
        },
        "spotify::playback::shuffle": {
          on: true,
        },
        "spotify::playback::transfer": {
          device_id: "d1",
        },
        "spotify::playback::volume": {
          percent: 0,
        },
        "spotify::playlists::remove-followed": {
          id: "37i9dQZF1DXcBWIGoYBM5M",
          name_now: "Mint",
        },
        "spotify::playlist-items::add": {
          id: "i1",
          uris: ["spotify:track:4iV5W9uYEdYUVa79Axb7Rh"],
        },
        "spotify::playlist-items::remove": {
          id: "i1",
          uris: ["spotify:track:4iV5W9uYEdYUVa79Axb7Rh"],
        },
        "spotify::playlist-items::reorder": {
          id: "i1",
          insert_before: 0,
          range_start: 0,
        },
        "spotify::playlist-items::replace": {
          id: "i1",
          items_now: 3,
          name_now: "Trip",
          snapshot_id: "s1",
          uris: ["spotify:track:4iV5W9uYEdYUVa79Axb7Rh"],
        },
        "spotify::playlists::create": {
          name: "French",
        },
        "spotify::playlists::remove": {
          id: "i1",
        },
        "spotify::playlists::set-access": {
          access: "public",
          access_now: "private",
          id: "i1",
          name_now: "Trip",
        },
        "spotify::playlists::update": {
          collaborative: true,
          id: "i1",
        },
        "spotify::queue::add": {
          uri: "spotify:track:4iV5W9uYEdYUVa79Axb7Rh",
        },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});
