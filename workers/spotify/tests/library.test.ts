// The catalog and playlist functions with a stand-in for connect: what they ask connect to send,
// and what they make of Spotify's answers. No engine, no connect, no Spotify.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import { Result } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  addPlaylistItems,
  createPlaylist,
  getPlaylist,
  listPlaylistItems,
  listPlaylists,
  OtherAccess,
  removePlaylist,
  removePlaylistItems,
  reorderPlaylistItems,
  replacePlaylistItems,
  search,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { episode, page, playlistAnswer, track } from "./fixtures.ts";

const success = <A, E>(result: Result.Result<A, E>): A => {
  assert.ok(Result.isSuccess(result), JSON.stringify(result));
  return result.success;
};

test("search asks for tracks unless told otherwise and hands back the tracks", async () => {
  const { run, sent } = withConnect(functions, {
    body: { tracks: page([track("t1")]) },
    status: 200,
  });
  const found = success(
    await run(call(search, { account: "personal", query: "karma police" }))
  );
  assert.deepEqual(sent, [
    {
      account: "personal",
      method: "GET",
      path: "/v1/search",
      query: { q: "karma police", type: "track" },
      service: "spotify",
    },
  ]);
  assert.deepEqual(Object.keys(found), ["tracks"]);
  assert.equal(found.tracks?.[0]?.uri, "spotify:track:t1");
  assert.equal(found.tracks?.[0]?.artists[0]?.name, "Some Artist");
  assert.ok(!("popularity" in (found.tracks?.[0] ?? {})));
});

test("search skips the null entries Spotify puts among playlists", async () => {
  const { run, sent } = withConnect(functions, {
    body: { playlists: page([null, playlistAnswer("p1"), null]) },
    status: 200,
  });
  const found = success(
    await run(
      call(search, { limit: 10, query: "focus", types: ["playlist", "track"] })
    )
  );
  assert.equal(sent[0]?.query?.type, "playlist,track");
  assert.equal(sent[0]?.query?.limit, "10");
  assert.deepEqual(
    found.playlists?.map((p) => p.id),
    ["p1"]
  );
});

test("listing playlists gives where the next page starts and counts items under either name", async () => {
  const { run, sent } = withConnect(functions, {
    body: page([playlistAnswer("p1"), playlistAnswer("p2", { tracks: 7 })], {
      next: "https://api.spotify.com/v1/me/playlists?offset=12",
      offset: 10,
      total: 30,
    }),
    status: 200,
  });
  const listed = success(
    await run(call(listPlaylists, { limit: 2, offset: 10 }))
  );
  assert.deepEqual(sent[0]?.query, { limit: "2", offset: "10" });
  assert.equal(sent[0]?.path, "/v1/me/playlists");
  assert.equal(listed.next_offset, 12);
  assert.equal(listed.total, 30);
  assert.deepEqual(
    listed.playlists.map((p) => p.items_total),
    [3, 7]
  );
  assert.equal(listed.playlists[0]?.owner.display_name, null);
});

test("the last page of playlists has no next offset", async () => {
  const { run } = withConnect(functions, {
    body: page([playlistAnswer("p1")]),
    status: 200,
  });
  const listed = success(await run(call(listPlaylists, {})));
  assert.equal(listed.next_offset, null);
});

test("reading a playlist reads it by id", async () => {
  const { run, sent } = withConnect(functions, {
    body: { ...playlistAnswer("p1", { items: 2 }), description: null },
    status: 200,
  });
  const read = success(await run(call(getPlaylist, { id: "p1" })));
  assert.equal(sent[0]?.path, "/v1/playlists/p1");
  assert.equal(read.items_total, 2);
  assert.equal(read.description, null);
});

test("an id that could leave the playlist's path is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 200 });
  const result = await run(call(getPlaylist, { id: "../me" }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("playlist items come from item, or from the older track, and an item Spotify lost is null", async () => {
  const { run, sent } = withConnect(functions, {
    body: page(
      [
        {
          added_at: "2026-12-01T10:00:00Z",
          is_local: false,
          item: track("t1"),
        },
        { added_at: "2026-12-01T10:01:00Z", is_local: false, track: episode },
        { added_at: null, is_local: false, item: null, track: null },
      ],
      { total: 3 }
    ),
    status: 200,
  });
  const listed = success(await run(call(listPlaylistItems, { id: "p1" })));
  assert.equal(sent[0]?.path, "/v1/playlists/p1/items");
  assert.equal(sent[0]?.query?.additional_types, "track,episode");
  assert.deepEqual(
    listed.items.map((entry) => entry.item?.uri ?? null),
    ["spotify:track:t1", "spotify:episode:e1", null]
  );
  assert.equal(listed.next_offset, null);
});

test("a new playlist is private", async () => {
  const { run, sent } = withConnect(functions, {
    body: playlistAnswer("new1", { items: 0 }),
    status: 201,
  });
  const made = success(
    await run(call(createPlaylist, { description: "test", name: "Test" }))
  );
  assert.deepEqual(sent[0]?.body, {
    description: "test",
    name: "Test",
    public: false,
  });
  assert.equal(sent[0]?.method, "POST");
  assert.equal(sent[0]?.path, "/v1/me/playlists");
  assert.equal(made.id, "new1");
});

const says = {
  collaborative: { collaborative: true, public: false },
  private: { collaborative: false, public: false },
  public: { collaborative: false, public: true },
  unknown: { collaborative: false, public: null },
} as const;
type Says = keyof typeof says;
const MESSAGE = {
  collaborative: /Spotify says that everyone who can open it can change it/u,
  public: /Spotify says that it is public, so anyone/u,
  unknown: /Spotify did not say who can open it now/u,
} as const;

/**
 * Spotify saying each in turn of a new playlist: in its answer to making it, then each time it is
 * read. "lost" is an answer that does not come.
 */
const spotifySaying = (
  answers: readonly (Says | "lost")[],
  closing: "taken" | "refused" = "taken"
) => {
  let asked = 0;
  return withConnect(functions, ({ method }) => {
    if (method === "PUT") {
      return { body: null, status: closing === "taken" ? 200 : 500 };
    }
    const said = answers[asked] ?? "lost";
    asked += 1;
    return said === "lost"
      ? { body: { error: "words of the service" }, status: 500 }
      : { body: { ...playlistAnswer("new1"), ...says[said] }, status: 200 };
  });
};

const MADE = ["POST /v1/me/playlists", "GET /v1/playlists/new1"];
const CLOSED = [...MADE, "PUT /v1/playlists/new1", "GET /v1/playlists/new1"];

test("a new playlist Spotify says is private is looked at once, and left alone", async () => {
  const { run, sent } = spotifySaying(["private", "private"]);
  const made = success(await run(call(createPlaylist, { name: "Test" })));
  assert.deepEqual([made.public, made.collaborative], [false, false]);
  assert.deepEqual(sent.map(wentTo), MADE);
});

for (const answers of [
  // How others report it: private in the answer, public once it is read.
  ["private", "public", "private"],
  ["private", "unknown", "private"],
  ["private", "collaborative", "private"],
  ["private", "lost", "private"],
  ["public", "public", "private"],
  ["unknown", "unknown", "private"],
] as const) {
  test(`a new playlist Spotify calls ${answers.join(", then ")} is closed again and handed on as private`, async () => {
    const { run, sent } = spotifySaying(answers);
    const made = success(await run(call(createPlaylist, { name: "Test" })));
    assert.deepEqual([made.public, made.collaborative], [false, false]);
    assert.deepEqual(sent.map(wentTo), CLOSED);
    assert.deepEqual(sent[2]?.body, { collaborative: false, public: false });
  });
}

for (const [answers, closing, access] of [
  [["private", "public", "public"], "taken", "public"],
  [["private", "collaborative", "collaborative"], "taken", "collaborative"],
  [["private", "unknown", "unknown"], "taken", "unknown"],
  // Closed, and then not to be read: nobody knows.
  [["public", "public", "lost"], "taken", "unknown"],
  // Not closed: what was last said of it holds.
  [["private", "public"], "refused", "public"],
  [["public", "lost"], "refused", "public"],
  [["private", "unknown"], "refused", "unknown"],
  [["private", "lost"], "refused", "unknown"],
] as const) {
  test(`a new playlist Spotify calls ${answers.join(", then ")}, closing it ${closing}, is said to exist and be ${access}`, async () => {
    const { run, sent } = spotifySaying(answers, closing);
    const result = await run(call(createPlaylist, { name: "Focus" }));
    assert.ok(
      Result.isFailure(result) && result.failure instanceof OtherAccess,
      JSON.stringify(result)
    );
    const { id, made, message } = result.failure;
    assert.deepEqual([result.failure.access, id, made], [access, "new1", true]);
    assert.match(message, /The playlist new1 was made and exists now/u);
    assert.match(message, MESSAGE[access]);
    // A failure ends up in traces: it names the playlist by its id, never by the person's words.
    assert.ok(!message.includes("Focus"));
    assert.equal(sent.filter(({ method }) => method === "POST").length, 1);
  });
}

test("removing a playlist removes it from the library", async () => {
  const { run, sent } = withConnect(functions, { body: null, status: 200 });
  const removed = success(await run(call(removePlaylist, { id: "p1" })));
  assert.deepEqual(sent[0], {
    method: "DELETE",
    path: "/v1/me/library",
    query: { uris: "spotify:playlist:p1" },
    service: "spotify",
  });
  assert.deepEqual(removed, { id: "p1" });
});

test("adding items takes links or URIs and sends URIs", async () => {
  const { run, sent } = withConnect(functions, {
    body: { snapshot_id: "snap2" },
    status: 201,
  });
  const changed = success(
    await run(
      call(addPlaylistItems, {
        id: "p1",
        position: 0,
        uris: [
          "https://open.spotify.com/intl-de/track/t2?si=abc",
          "spotify:episode:e1",
        ],
      })
    )
  );
  assert.deepEqual(sent[0]?.body, {
    position: 0,
    uris: ["spotify:track:t2", "spotify:episode:e1"],
  });
  assert.equal(sent[0]?.method, "POST");
  assert.deepEqual(changed, { snapshot_id: "snap2" });
});

test("something that is not a Spotify URI or link is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: {}, status: 201 });
  const result = await run(
    call(addPlaylistItems, { id: "p1", uris: ["https://example.com/track/1"] })
  );
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

test("reordering moves a range, against the version it was planned on", async () => {
  const { run, sent } = withConnect(functions, {
    body: { snapshot_id: "snap3" },
    status: 200,
  });
  success(
    await run(
      call(reorderPlaylistItems, {
        id: "p1",
        insert_before: 0,
        range_length: 2,
        range_start: 3,
        snapshot_id: "snap2",
      })
    )
  );
  assert.equal(sent[0]?.method, "PUT");
  assert.deepEqual(sent[0]?.body, {
    insert_before: 0,
    range_length: 2,
    range_start: 3,
    snapshot_id: "snap2",
  });
});

test("replacing with an empty list empties the playlist", async () => {
  const { run, sent } = withConnect(functions, {
    body: { snapshot_id: "snap4" },
    status: 200,
  });
  success(await run(call(replacePlaylistItems, { id: "p1", uris: [] })));
  assert.deepEqual(sent[0]?.body, { uris: [] });
  assert.equal(sent[0]?.method, "PUT");
});

test("removing items sends each as an object with its URI", async () => {
  const { run, sent } = withConnect(functions, {
    body: { snapshot_id: "snap5" },
    status: 200,
  });
  success(
    await run(
      call(removePlaylistItems, {
        id: "p1",
        uris: ["https://open.spotify.com/track/t1"],
      })
    )
  );
  assert.equal(sent[0]?.method, "DELETE");
  assert.deepEqual(sent[0]?.body, { items: [{ uri: "spotify:track:t1" }] });
});

test("a playlist Spotify gives no count for has items_total null, not 0", async () => {
  const { run } = withConnect(functions, {
    body: playlistAnswer("p9", {}),
    status: 200,
  });
  const read = success(await run(call(getPlaylist, { id: "p9" })));
  assert.equal(read.items_total, null);
});
