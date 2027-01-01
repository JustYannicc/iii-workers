// The catalog and playlist functions with a stand-in for connect: what they ask connect to send,
// and what they make of Spotify's answers. No engine, no connect, no Spotify.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import { Result } from "effect";
import { call } from "iii-effect";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  addPlaylistItems,
  AsksFirst,
  createPlaylist,
  describeReplacePlaylistItems,
  getPlaylist,
  listPlaylistItems,
  listPlaylists,
  NotWhatWasApproved,
  OtherAccess,
  removeFollowedPlaylist,
  removePlaylist,
  removePlaylistItems,
  reorderPlaylistItems,
  replacePlaylistItems,
  search,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { approvedCall, fromSession, gate, standIn } from "./change.ts";
import {
  album,
  artist,
  episode,
  page,
  playlistAnswer,
  track,
} from "./fixtures.ts";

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
  assert.deepEqual(Object.keys(found).toSorted(), [
    "left_out",
    "pages",
    "tracks",
  ]);
  assert.equal(found.left_out, 0);
  assert.deepEqual(found.pages, {
    track: { more: false, next_offset: null, total: 1 },
  });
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
  assert.equal(found.left_out, 2);
  assert.deepEqual(found.pages, {
    playlist: { more: false, next_offset: null, total: 3 },
  });
  assert.equal(sent[0]?.query?.type, "playlist,track");
  assert.equal(sent[0]?.query?.limit, "10");
  assert.deepEqual(
    found.playlists?.map((p) => p.id),
    ["p1"]
  );
});

test("search continues each kind separately and counts withheld playlists in the offset", async () => {
  const { run, sent } = withConnect(functions, ({ query }) => {
    if (query?.offset === "2") {
      return {
        body: {
          playlists: page([playlistAnswer("p2")], { offset: 2, total: 3 }),
        },
        status: 200,
      };
    }
    return {
      body: {
        albums: page([album]),
        // A short page: Spotify's link goes on past what it left out.
        artists: page([artist], {
          next: "https://api.spotify.com/v1/search?limit=2&offset=2&type=artist",
          total: 4,
        }),
        playlists: page([null, playlistAnswer("p1")], {
          next: "next",
          total: 3,
        }),
        tracks: page([track("t1"), track("t2")]),
      },
      status: 200,
    };
  });
  const first = success(
    await run(
      call(search, {
        limit: 2,
        query: "focus",
        types: ["track", "album", "artist", "playlist"],
      })
    )
  );
  assert.deepEqual(first.pages, {
    album: { more: false, next_offset: null, total: 1 },
    artist: { more: true, next_offset: 2, total: 4 },
    playlist: { more: true, next_offset: 2, total: 3 },
    track: { more: false, next_offset: null, total: 2 },
  });
  assert.equal(first.left_out, 1);
  const offset = first.pages.playlist?.next_offset;
  assert.equal(offset, 2);
  const last = success(
    await run(
      call(search, { limit: 2, offset, query: "focus", types: ["playlist"] })
    )
  );
  assert.equal(sent[1]?.query?.type, "playlist");
  assert.equal(last.playlists?.[0]?.id, "p2");
  assert.equal(last.left_out, 0);
  assert.deepEqual(last.pages, {
    playlist: { more: false, next_offset: null, total: 3 },
  });
});

test("search says there is more when Spotify counts more and links to no page", async () => {
  const { run } = withConnect(functions, {
    body: { tracks: page([track("t1")], { total: 9 }) },
    status: 200,
  });
  const found = success(await run(call(search, { query: "focus" })));
  assert.deepEqual(found.pages.track, {
    more: true,
    next_offset: null,
    total: 9,
  });
});

test("search advances past empty pages and never offers an offset beyond Spotify's limit", async () => {
  const { run } = withConnect(functions, ({ query }) => {
    const offset = Number(query?.offset);
    const items = offset === 1000 ? [track("t1")] : [];
    return {
      body: { tracks: page(items, { next: "next", offset, total: 1010 }) },
      status: 200,
    };
  });
  const first = success(
    await run(call(search, { offset: 995, query: "focus" }))
  );
  assert.deepEqual(first.pages.track, {
    more: true,
    next_offset: 1000,
    total: 1010,
  });
  const last = success(
    await run(call(search, { offset: 1000, query: "focus" }))
  );
  assert.deepEqual(last.pages.track, {
    more: true,
    next_offset: null,
    total: 1010,
  });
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

test("an empty entry in the list is left out, and the next page still starts behind it", async () => {
  const { run } = withConnect(functions, {
    body: page([playlistAnswer("p1"), null, playlistAnswer("p2")], {
      next: "the second page",
      total: 30,
    }),
    status: 200,
  });
  const listed = success(await run(call(listPlaylists, {})));
  assert.deepEqual(
    listed.playlists.map(({ id }) => id),
    ["p1", "p2"]
  );
  assert.equal(listed.next_offset, 3);
  assert.equal(listed.left_out, 1);
});

test("an empty page that says more follow is passed by, up to where the list ends", async () => {
  const { run, sent } = withConnect(functions, ({ query }) => {
    const offset = Number(query?.offset ?? 0);
    const items = offset === 20 ? [playlistAnswer("p1")] : [];
    return {
      body: page(items, { next: "another page", offset, total: 45 }),
      status: 200,
    };
  });
  const startsFrom = async (offset: number): Promise<(number | null)[]> => {
    assert.ok(sent.length < 10, "the list has no end");
    const listed = success(await run(call(listPlaylists, { offset })));
    const next = listed.next_offset;
    return next === null ? [null] : [next, ...(await startsFrom(next))];
  };
  assert.deepEqual(await startsFrom(0), [20, 21, 41, null]);
  assert.equal(sent.length, 4);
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

/** What Spotify answers to closing it; an answer that is lost may have closed it all the same. */
const CLOSING = { lost: 503, moved: 302, refused: 403, taken: 200 } as const;

/**
 * Spotify saying each in turn of a new playlist: in its answer to making it, then each time it is
 * read. "lost" is an answer that does not come.
 */
const spotifySaying = (
  answers: readonly (Says | "lost")[],
  closing: keyof typeof CLOSING = "taken"
) => {
  let asked = 0;
  return withConnect(functions, ({ method }) => {
    if (method === "PUT") {
      return { body: null, status: CLOSING[closing] };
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
  // Open in the answer itself, though it is read as private then.
  ["public", "private", "private"],
  ["collaborative", "private", "private"],
  ["unknown", "private", "private"],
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
  // Not closed: what is read then holds, or what was last said when it cannot be read.
  [["private", "public", "public"], "refused", "public"],
  [["private", "public", "lost"], "refused", "public"],
  [["public", "lost", "lost"], "refused", "public"],
  [["private", "unknown", "unknown"], "refused", "unknown"],
  // The answer to closing it is lost, so only another look says what it is.
  [["private", "public", "public"], "lost", "public"],
  [["private", "public", "lost"], "lost", "unknown"],
  // A redirect does not say whether it was closed either.
  [["private", "public", "public"], "moved", "public"],
  [["private", "public", "lost"], "moved", "unknown"],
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

test("a new playlist whose closing is not answered is looked at again, not said to be open", async () => {
  const { run, sent } = spotifySaying(["private", "public", "private"], "lost");
  const made = success(await run(call(createPlaylist, { name: "Test" })));
  assert.deepEqual([made.public, made.collaborative], [false, false]);
  assert.deepEqual(sent.map(wentTo), CLOSED);
});

/** Spotify with a playlist called "Focus" of this person; the account's own is "me". */
const focusOf = (owner: string) =>
  withConnect(
    functions,
    ({ method }) => ({
      body:
        method === "GET"
          ? {
              ...playlistAnswer("p1"),
              name: "Focus",
              owner: { display_name: null, id: owner },
            }
          : null,
      status: 200,
    }),
    { account: { identity: { id: "me", name: "Me" } } }
  );

test("removing the person's own playlist looks whose it is, then takes it out of the library", async () => {
  const { run, sent } = focusOf("me");
  const removed = success(await run(call(removePlaylist, { id: "p1" })));
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/playlists/p1",
    "DELETE /v1/me/library?uris=spotify%3Aplaylist%3Ap1",
  ]);
  assert.deepEqual(removed, { id: "p1" });
});

test("somebody else's playlist is left to the function that asks", async () => {
  const { run, sent } = focusOf("somebody");
  const result = await run(call(removePlaylist, { id: "p1" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof AsksFirst);
  const { function_id, message, reason } = result.failure;
  assert.equal(reason, "not_theirs");
  assert.equal(function_id, removeFollowedPlaylist.id);
  assert.ok(message.includes(function_id));
  // A failure ends up in traces: neither the playlist's words nor whose it is.
  assert.doesNotMatch(JSON.stringify(result.failure), /Focus|somebody"/u);
  assert.deepEqual(sent.map(wentTo), ["GET /v1/playlists/p1"]);
});

test("a playlist Spotify does not name is left to the function that asks too", async () => {
  const { run, sent } = withConnect(functions, ({ path }) =>
    path === "/v1/me/playlists"
      ? { body: page([]), status: 200 }
      : { body: null, status: 404 }
  );
  const result = await run(call(removePlaylist, { id: "p1" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof AsksFirst);
  assert.equal(result.failure.reason, "not_named");
  assert.equal(result.failure.function_id, removeFollowedPlaylist.id);
  assert.ok(sent.every(({ method }) => method === "GET"));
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

/** Spotify with a playlist of three items, taking a change of them. */
const withThree = () =>
  standIn(({ method }) => ({
    body: method === "GET" ? playlistAnswer("p1") : { snapshot_id: "snap4" },
    status: 200,
  }));
const three = {
  id: "p1",
  items_now: 3,
  name_now: "Playlist p1",
  snapshot_id: "snap1",
};

test("nothing is replaced without the person's approval, and nothing is read", async () => {
  gate.clear();
  const { run, sent } = withThree();
  const result = await run(
    call(replacePlaylistItems, { ...three, uris: [] }, fromSession)
  );
  assert.ok(Result.isFailure(result));
  assert.equal(result.failure._tag, "NeedsPersonApproval");
  assert.deepEqual(sent, []);
});

test("replacing with an empty list empties the playlist the call names", async () => {
  const { run, sent } = withThree();
  success(
    await run(approvedCall(replacePlaylistItems, { ...three, uris: [] }))
  );
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/playlists/p1",
    "PUT /v1/playlists/p1/items",
  ]);
  assert.deepEqual(sent[1]?.body, { uris: [] });
});

for (const [what, wrong] of [
  ["another name", { name_now: "Focus" }],
  ["another number of items", { items_now: 2 }],
  ["a number Spotify gives as unknown", { items_now: null }],
  ["another version, with as many items,", { snapshot_id: "snap0" }],
] as const) {
  test(`nothing is replaced in a playlist the call gives ${what}`, async () => {
    const { run, sent } = withThree();
    const result = await run(
      approvedCall(replacePlaylistItems, { ...three, ...wrong, uris: [] })
    );
    assert.ok(
      Result.isFailure(result) && result.failure instanceof NotWhatWasApproved
    );
    // A failure ends up in traces: it never holds the name.
    assert.doesNotMatch(
      `${result.failure.message}${JSON.stringify(result.failure)}`,
      /Focus|Playlist p1/u
    );
    assert.deepEqual(sent.map(wentTo), ["GET /v1/playlists/p1"]);
  });
}

const URI = "spotify:track:t1";
for (const [items_now, uris, says_] of [
  [0, [], 'Leave the Spotify playlist "Home" empty, as it is now'],
  [0, [URI], 'Put 1 in the Spotify playlist "Home", which is empty now'],
  [
    52,
    [URI, URI],
    'Take all 52 songs and episodes out of the Spotify playlist "Home" and put 2 in',
  ],
  [
    1,
    [],
    'Take the one song or episode out of the Spotify playlist "Home" and leave it empty',
  ],
  [
    null,
    [URI],
    'Take every song and episode, however many, out of the Spotify playlist "Home" and put 1 in',
  ],
] as const) {
  test(`the line of a replacement says what goes and what comes: ${items_now} and ${uris.length}`, async () => {
    const { run } = withConnect(functions, { body: null, status: 200 });
    const line = success(
      await run(
        call(describeReplacePlaylistItems, {
          arguments: {
            id: "p1",
            items_now,
            name_now: "Home",
            snapshot_id: "snap1",
            uris,
          },
        })
      )
    );
    assert.equal(
      line.summary,
      `${says_}${items_now === 0 ? "" : ". For 30 days you can bring back what was in it from its History in Spotify's phone app"}. As default account (p1)`
    );
  });
}

for (const [kind, long] of [
  ["words", "Road trip ".repeat(40)],
  ["control characters", "\u0001".repeat(300)],
  ["characters that turn the line round", "\u202E".repeat(300)],
] as const) {
  test(`the line of a replacement fits what the gate shows: ${kind}`, async () => {
    const { run } = withConnect(functions, { body: null, status: 200 });
    const { summary } = success(
      await run(
        call(describeReplacePlaylistItems, {
          arguments: {
            account: "a".repeat(32),
            id: "37i9dQZF1DXcBWIGoYBM5M",
            items_now: 10_000,
            name_now: long,
            snapshot_id: "snap1",
            uris: Array.from({ length: 100 }, () => URI),
          },
        })
      )
    );
    assert.ok(summary.length <= 256, `${summary.length}: ${summary}`);
    assert.match(summary, /put 100 in\. For 30 days .*\. As account "a{32}"/u);
    assert.doesNotMatch(summary, /[\p{Cc}\u202E]/u);
  });
}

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

test("every field a replacement of a playlist's items takes changes its line", async () => {
  const { run } = withConnect(functions, { body: null, status: 200 });
  assert.deepEqual(
    await unshownFields({
      contract: replacePlaylistItems,
      crowd: { name_now: "Road trip ".repeat(40) },
      held: {
        id: "name_now, which has to be that playlist's; the line has the id when there is room",
        snapshot_id: "it is the version itself: at another one nothing changes",
      },
      lineOf: async (input) =>
        success(
          await run(call(describeReplacePlaylistItems, { arguments: input }))
        ).summary,
      plain: {
        id: "p1",
        items_now: 12,
        name_now: "Home",
        snapshot_id: "snap1",
        uris: [URI],
      },
      samples: [
        { account: "work" },
        { items_now: 13 },
        { items_now: 1 },
        { items_now: 0 },
        { items_now: null },
        { name_now: "Work" },
        // What comes in can be taken out again, so the line counts it.
        { uris: [] },
        { uris: [URI, URI] },
      ],
    }),
    []
  );
});
