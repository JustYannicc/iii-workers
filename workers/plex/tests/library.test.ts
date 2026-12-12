// Rating, playlists, collections, players and playback against a stand-in for connect and the
// server: what is asked of Plex, and what refuses with the route it needs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { call, serve } from "iii-effect";
import { NotOffered } from "watching/backend";

import {
  castItem,
  controlPlayback,
  createPlaylist,
  download,
  listPlayers,
  rateItem,
  seekPlayback,
  removeFromCollection,
  shareLibrary,
} from "../src/contracts.ts";
import { libraryLive } from "../src/library.ts";
import { playbackLive } from "../src/playback.ts";
import { server } from "../src/service.ts";

const MACHINE = "abc123machine";

const answers = (routes: Record<string, unknown>) => (sent: Sent) => {
  if (sent.path === "/") {
    return {
      body: { MediaContainer: { machineIdentifier: MACHINE } },
      status: 200,
    };
  }
  return { body: routes[sent.path] ?? {}, status: 200 };
};

const standIn = (routes: Record<string, unknown> = {}) =>
  withConnect(serve(...libraryLive, ...playbackLive), answers(routes), {
    service: server.service,
  });

await test("a rating goes to the server as Plex's half stars, and clearing it sends -1", async () => {
  const { run, sent } = standIn();
  await run(call(rateItem, { id: "101", rating: 8 }));
  await run(call(rateItem, { id: "101", rating: null }));
  assert.deepEqual(
    sent.map(({ query }) => query?.rating),
    ["8", "-1"]
  );
  assert.equal(sent[0]?.path, "/:/rate");
});

await test("a playlist is made from the server's own item addresses, in order", async () => {
  const { run, sent } = standIn({
    "/playlists": { MediaContainer: { Metadata: [{ ratingKey: "900" }] } },
  });
  const result = await run(
    call(createPlaylist, { item_ids: ["101", "202"], title: "Rainy day" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { id: "900" });
  assert.equal(
    sent.at(-1)?.query?.uri,
    `server://${MACHINE}/com.plexapp.plugins.library/library/metadata/101,202`
  );
});

await test("taking an item out of a collection names both in the path", async () => {
  const { run, sent } = standIn();
  await run(call(removeFromCollection, { collection: "55", item_id: "101" }));
  assert.deepEqual(
    { method: sent.at(-1)?.method, path: sent.at(-1)?.path },
    { method: "DELETE", path: "/library/collections/55/items/101" }
  );
});

await test("players come from the server, and commands go through it with the player named", async () => {
  const { run, sent } = standIn({
    "/clients": {
      MediaContainer: {
        Server: [
          {
            machineIdentifier: "tv-1",
            name: "Living Room",
            product: "Plex for Android (TV)",
          },
        ],
      },
    },
  });
  const players = await run(call(listPlayers, {}));
  assert.ok(players._tag === "Success");
  assert.deepEqual(players.success.players, [
    { id: "tv-1", name: "Living Room", product: "Plex for Android (TV)" },
  ]);
  await run(call(seekPlayback, { player: "tv-1", position_seconds: 90 }));
  const seek = sent.at(-1);
  assert.equal(seek?.path, "/player/playback/seekTo");
  assert.equal(seek?.query?.["X-Plex-Target-Client-Identifier"], "tv-1");
  assert.equal(seek?.query?.offset, "90000");
  await run(call(controlPlayback, { action: "pause", player: "tv-1" }));
  assert.equal(sent.at(-1)?.path, "/player/playback/pause");
  const asked = sent.length;
  const cast = await run(call(castItem, { item_id: "101", player: "tv-1" }));
  assert.ok(cast._tag === "Failure" && cast.failure instanceof NotOffered);
  assert.equal(sent.length, asked);
});

await test("what this worker does not do refuses with its route, and asks Plex nothing", async () => {
  const { run, sent } = standIn();
  const downloaded = await run(call(download, { id: "101" }));
  assert.ok(
    downloaded._tag === "Failure" && downloaded.failure instanceof NotOffered
  );
  const shared = await run(
    call(shareLibrary, { libraries: ["1"], with: "a friend" })
  );
  assert.ok(shared._tag === "Failure" && shared.failure instanceof NotOffered);
  assert.ok(shared.failure.route.length > 0);
  assert.equal(sent.length, 0);
});
