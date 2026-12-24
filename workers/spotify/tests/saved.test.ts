// The library and what the person listens to, with a stand-in for connect. The answers are shaped as
// Spotify's description of its Web API for personal apps gives them
// (https://developer.spotify.com/reference/web-api/open-api-schema-personal.yaml). No engine, no
// connect, no Spotify.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { refusedWith, withConnect as connectStandIn } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  checkLibrary,
  describeRemoveFromLibrary,
  listFollowedArtists,
  listRecentlyPlayed,
  listSavedAlbums,
  listSavedEpisodes,
  listSavedShows,
  listSavedTracks,
  listTopArtists,
  listTopTracks,
  NotWhatWasApproved,
  removeFromLibrary,
  saveToLibrary,
  seek,
} from "../src/contracts.ts";
import { functions as served } from "../src/functions.ts";
import { spotify } from "../src/service.ts";
import { approvedCall, fromSession, gate, standIn } from "./change.ts";
import {
  album,
  artist,
  calledSo,
  episode,
  page,
  show,
  track,
} from "./fixtures.ts";

/** Every right a sign-in from today is granted. */
const GRANTED = [...spotify.auth.scopes, ...spotify.auth.more_scopes];

const withConnect = (
  functions: typeof served,
  answer: Answer | ((sent: Sent) => Answer),
  scopes: readonly string[] = GRANTED
) => connectStandIn(functions, answer, { account: { scopes: [...scopes] } });

const functions = served;

const ADDED = "2026-12-01T10:00:00Z";
const ARTIST = { id: "a1", name: "Some Artist", uri: "spotify:artist:a1" };
const ALBUM = {
  id: "al1",
  name: "Some Album",
  release_date: "1997-05-21",
  uri: "spotify:album:al1",
};
/** A track as the worker hands it on. */
const TRACK = {
  album: ALBUM,
  artists: [ARTIST],
  duration_ms: 200_000,
  explicit: false,
  id: "t1",
  name: "Track t1",
  type: "track",
  uri: "spotify:track:t1",
};

test("saving takes links and URIs, and sends them on Spotify's one path for the library", async () => {
  const { run, sent } = withConnect(functions, { body: null, status: 200 });
  const result = await run(
    call(saveToLibrary, {
      account: "personal",
      uris: [
        "https://open.spotify.com/intl-de/track/t1?si=abc",
        "spotify:album:al1",
        "spotify:show:s1",
        "spotify:episode:e1",
      ],
    })
  );
  assert.deepEqual(sent, [
    {
      account: "personal",
      method: "PUT",
      path: "/v1/me/library",
      query: {
        uris: "spotify:track:t1,spotify:album:al1,spotify:show:s1,spotify:episode:e1",
      },
      service: "spotify",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    uris: [
      "spotify:track:t1",
      "spotify:album:al1",
      "spotify:show:s1",
      "spotify:episode:e1",
    ],
  });
});

/** Spotify calling everything "Karma Police", and taking a removal. */
const karma = (sent: Sent) => ({
  body: sent.method === "GET" ? calledSo(sent, () => "Karma Police") : null,
  status: 200,
});

test("removing looks what each is called first, then sends one deletion", async () => {
  const { run, sent } = standIn(karma);
  const result = await run(
    approvedCall(removeFromLibrary, {
      items: [
        {
          name_now: "Karma Police",
          uri: "https://open.spotify.com/track/t1?si=abc",
        },
      ],
    })
  );
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/v1/tracks",
      query: { ids: "t1" },
      service: "spotify",
    },
    {
      method: "DELETE",
      path: "/v1/me/library",
      query: { uris: "spotify:track:t1" },
      service: "spotify",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { uris: ["spotify:track:t1"] });
});

test("nothing is removed without the person's approval, and nothing is read", async () => {
  gate.clear();
  const { run, sent } = standIn(karma);
  const items = [{ name_now: "Karma Police", uri: "spotify:track:t1" }];
  const result = await run(call(removeFromLibrary, { items }, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NeedsPersonApproval");
  assert.deepEqual(sent, []);
});

test("nothing is removed when one of them is called otherwise, or cannot be read", async () => {
  const items = [
    { name_now: "Karma Police", uri: "spotify:track:t1" },
    { name_now: "OK Computer", uri: "spotify:album:al1" },
  ];
  const named = standIn(karma);
  const other = await named.run(approvedCall(removeFromLibrary, { items }));
  assert.ok(
    other._tag === "Failure" && other.failure instanceof NotWhatWasApproved
  );
  assert.deepEqual([other.failure.what, other.failure.id], ["album", "al1"]);
  // A failure ends up in traces: it never holds the names.
  assert.doesNotMatch(
    `${other.failure.message}${JSON.stringify(other.failure)}`,
    /OK Computer|Karma/u
  );
  const lost = standIn({ body: null, status: 404 });
  const unread = await lost.run(approvedCall(removeFromLibrary, { items }));
  assert.equal(unread._tag, "Failure");
  assert.ok(
    [...named.sent, ...lost.sent].every(({ method }) => method === "GET")
  );
});

test("several of a kind are read at once, as many as Spotify takes, and one it does not have stops it", async () => {
  const items = Array.from({ length: 40 }, (_, at) => ({
    name_now: `Name a${at}`,
    uri: `spotify:album:a${at}`,
  }));
  const all = standIn((sent) => ({
    body: sent.method === "GET" ? calledSo(sent, (one) => `Name ${one}`) : null,
    status: 200,
  }));
  const removed = await all.run(approvedCall(removeFromLibrary, { items }));
  assert.ok(removed._tag === "Success", JSON.stringify(removed));
  assert.deepEqual(
    all.sent.map(({ method, path, query }) => [
      method,
      path,
      String(query?.ids ?? query?.uris).split(",").length,
    ]),
    [
      ["GET", "/v1/albums", 20],
      ["GET", "/v1/albums", 20],
      ["DELETE", "/v1/me/library", 40],
    ]
  );
  const gone = standIn((sent) => ({
    body: calledSo(sent, (one) => (one === "a30" ? null : `Name ${one}`)),
    status: 200,
  }));
  const kept = await gone.run(approvedCall(removeFromLibrary, { items }));
  assert.ok(
    kept._tag === "Failure" && kept.failure instanceof NotWhatWasApproved
  );
  assert.deepEqual([kept.failure.what, kept.failure.id], ["album", "a30"]);
  assert.ok(gone.sent.every(({ method }) => method === "GET"));
});

interface LineOptions {
  readonly account?: string;
  readonly kinds?: readonly string[];
}
const lineOf = async (
  names: readonly string[],
  { account = "work", kinds = ["track"] }: LineOptions = {}
) => {
  const { run } = withConnect(functions, { body: null, status: 200 });
  const line = await run(
    call(describeRemoveFromLibrary, {
      arguments: {
        account,
        items: names.map((name_now, at) => ({
          name_now,
          uri: `spotify:${kinds[at % kinds.length]}:t${at}`,
        })),
      },
    })
  );
  assert.ok(line._tag === "Success", JSON.stringify(line));
  return line.success.summary;
};

test("the line of a removal names what goes, how many, and that the dates are lost", async () => {
  assert.equal(
    await lineOf(["Karma Police"]),
    'Take 1 song out of your Spotify library: "Karma Police". When it was saved is lost: saving it again gives it a new date. As account "work"'
  );
  assert.equal(
    await lineOf(["Karma Police", "Airbag"]),
    'Take 2 songs out of your Spotify library: "Karma Police", "Airbag". When they were saved is lost: saving them again gives them a new date. As account "work"'
  );
  assert.match(
    await lineOf(["Hits", "Airbag", "Karma Police"], {
      kinds: ["album", "track", "track"],
    }),
    /^Take 2 songs, 1 album out of your Spotify library: "Hits", "Airbag", "Karma Police"\./u
  );
});

for (const [kind, long] of [
  ["words", "Road trip ".repeat(40)],
  ["control characters", "\u0001".repeat(300)],
  ["characters that turn the line round", "\u202E".repeat(300)],
] as const) {
  test(`the line of forty removals fits what the gate shows: ${kind}`, async () => {
    const line = await lineOf(
      Array.from({ length: 40 }, () => long),
      { account: "a".repeat(32), kinds: ["track", "album", "show", "episode"] }
    );
    assert.ok(line.length <= 256, `${line.length}: ${line}`);
    assert.match(
      line,
      /^Take 10 songs, 10 albums, 10 shows, 10 episodes out .* and \d+ more\. .* As account "a{32}"$/u
    );
    assert.doesNotMatch(line, /[\p{Cc}\u202E]/u);
  });
}

test("an artist or a playlist is never saved without the person, and no more than 40 things at once", async () => {
  const { run, sent } = withConnect(functions, { body: null, status: 200 });
  const results = [
    await run(call(saveToLibrary, { uris: ["spotify:artist:a1"] })),
    await run(
      call(removeFromLibrary, {
        items: [{ name_now: "Focus", uri: "spotify:playlist:p1" }],
      })
    ),
    await run(call(saveToLibrary, { uris: ["spotify:user:someone"] })),
    await run(call(saveToLibrary, { uris: [] })),
    await run(
      call(saveToLibrary, {
        uris: Array.from({ length: 41 }, (_, at) => `spotify:track:t${at}`),
      })
    ),
  ];
  assert.ok(results.every(({ _tag }) => _tag === "Failure"));
  assert.deepEqual(sent, []);
});

test("what is saved comes back beside each thing asked about", async () => {
  const { run, sent } = withConnect(functions, {
    body: [true, false],
    status: 200,
  });
  const result = await run(
    call(checkLibrary, { uris: ["spotify:track:t1", "spotify:artist:a1"] })
  );
  assert.equal(sent[0]?.path, "/v1/me/library/contains");
  assert.deepEqual(sent[0]?.query, {
    uris: "spotify:track:t1,spotify:artist:a1",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    items: [
      { saved: true, uri: "spotify:track:t1" },
      { saved: false, uri: "spotify:artist:a1" },
    ],
  });
});

test("an answer that does not say it for each thing is not taken for one that does", async () => {
  const { run } = withConnect(functions, { body: [true], status: 200 });
  const result = await run(
    call(checkLibrary, { uris: ["spotify:track:t1", "spotify:track:t2"] })
  );
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "UnexpectedAnswer");
});

test("saved tracks come with when they were saved, one Spotify lost left out", async () => {
  const { run, sent } = withConnect(functions, {
    body: page(
      [
        { added_at: ADDED, track: track("t1") },
        { added_at: ADDED, track: null },
      ],
      {
        next: "https://api.spotify.com/v1/me/tracks?offset=12",
        offset: 10,
        total: 30,
      }
    ),
    status: 200,
  });
  const result = await run(call(listSavedTracks, { limit: 2, offset: 10 }));
  assert.equal(sent[0]?.path, "/v1/me/tracks");
  assert.deepEqual(sent[0]?.query, { limit: "2", offset: "10" });
  assert.ok(result._tag === "Success");
  // The next page starts after both entries, the lost one too.
  assert.deepEqual(result.success, {
    next_offset: 12,
    total: 30,
    tracks: [{ added_at: ADDED, track: TRACK }],
  });
});

test("saved albums, shows and episodes keep the contract's fields", async () => {
  const albums = withConnect(functions, {
    body: page([{ added_at: ADDED, album: { ...album, label: "Some Label" } }]),
    status: 200,
  });
  const listedAlbums = await albums.run(call(listSavedAlbums, {}));
  assert.equal(albums.sent[0]?.path, "/v1/me/albums");
  assert.ok(listedAlbums._tag === "Success");
  assert.deepEqual(listedAlbums.success, {
    albums: [{ added_at: ADDED, album: { ...ALBUM, artists: [ARTIST] } }],
    next_offset: null,
    total: 1,
  });

  const shows = withConnect(functions, {
    body: page([{ added_at: ADDED, show }]),
    status: 200,
  });
  const listedShows = await shows.run(call(listSavedShows, {}));
  assert.equal(shows.sent[0]?.path, "/v1/me/shows");
  assert.ok(listedShows._tag === "Success");
  assert.deepEqual(listedShows.success, {
    next_offset: null,
    shows: [
      {
        added_at: ADDED,
        show: {
          id: "s1",
          name: "A Show",
          total_episodes: 12,
          uri: "spotify:show:s1",
        },
      },
    ],
    total: 1,
  });

  const episodes = withConnect(functions, {
    body: page([{ added_at: ADDED, episode }]),
    status: 200,
  });
  const listedEpisodes = await episodes.run(call(listSavedEpisodes, {}));
  assert.equal(episodes.sent[0]?.path, "/v1/me/episodes");
  assert.ok(listedEpisodes._tag === "Success");
  assert.deepEqual(listedEpisodes.success, {
    episodes: [
      {
        added_at: ADDED,
        episode: {
          duration_ms: 1_800_000,
          id: "e1",
          name: "Episode One",
          release_date: "2026-11-30",
          show: { id: "s1", name: "A Show" },
          type: "episode",
          uri: "spotify:episode:e1",
        },
      },
    ],
    next_offset: null,
    total: 1,
  });
});

test("followed artists go on from the last one, until Spotify names none", async () => {
  const { run, sent } = withConnect(functions, ({ query }) => ({
    body: {
      artists: {
        cursors: { after: query?.after === undefined ? "a1" : null },
        href: "https://api.spotify.com/x",
        items: [artist],
        limit: 1,
        next: null,
        total: 2,
      },
    },
    status: 200,
  }));
  const first = await run(call(listFollowedArtists, { limit: 1 }));
  const last = await run(call(listFollowedArtists, { after: "a1", limit: 1 }));
  assert.equal(sent[0]?.path, "/v1/me/following");
  assert.deepEqual(
    sent.map(({ query }) => query),
    [
      { limit: "1", type: "artist" },
      { after: "a1", limit: "1", type: "artist" },
    ]
  );
  assert.ok(first._tag === "Success" && last._tag === "Success");
  assert.deepEqual(first.success, { artists: [ARTIST], next_after: "a1" });
  assert.equal(last.success.next_after, null);
});

test("what was played last says when and from where, and how to read further back", async () => {
  const { run, sent } = withConnect(functions, {
    body: {
      cursors: { after: "1764583200000", before: "1764579600000" },
      href: "https://api.spotify.com/x",
      items: [
        {
          context: { type: "album", uri: "spotify:album:al1" },
          played_at: "2025-12-01T10:00:00.000Z",
          track: track("t1"),
        },
        {
          context: null,
          played_at: "2025-12-01T09:00:00.000Z",
          track: track("t1"),
        },
      ],
      limit: 2,
      next: "https://api.spotify.com/v1/me/player/recently-played?before=1764579600000",
    },
    status: 200,
  });
  const result = await run(
    call(listRecentlyPlayed, { before: 1_764_590_000_000, limit: 2 })
  );
  assert.equal(sent[0]?.path, "/v1/me/player/recently-played");
  assert.deepEqual(sent[0]?.query, { before: "1764590000000", limit: "2" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_before: 1_764_579_600_000,
    played: [
      {
        context_uri: "spotify:album:al1",
        played_at: "2025-12-01T10:00:00.000Z",
        track: TRACK,
      },
      {
        context_uri: null,
        played_at: "2025-12-01T09:00:00.000Z",
        track: TRACK,
      },
    ],
  });
  const both = await run(call(listRecentlyPlayed, { after: 1, before: 2 }));
  assert.ok(both._tag === "Failure");
  assert.equal(sent.length, 1);
});

for (const [name, input, next] of [
  ["Spotify has no more, whatever its cursors say", {}, null],
  [
    "only what came after a moment was asked for",
    { after: 1_764_570_000_000 },
    "https://api.spotify.com/v1/me/player/recently-played?after=1",
  ],
] as const) {
  test(`there is nothing earlier to read on to when ${name}`, async () => {
    const { run } = withConnect(functions, {
      body: {
        cursors: { after: "1764583200000", before: "1764579600000" },
        items: [
          {
            context: null,
            played_at: "2025-12-01T10:00:00.000Z",
            track: track("t1"),
          },
        ],
        next,
      },
      status: 200,
    });
    const result = await run(call(listRecentlyPlayed, input));
    assert.ok(result._tag === "Success");
    assert.equal(result.success.next_before, null);
    assert.equal(result.success.played.length, 1);
  });
}

test("nothing played further back has no cursor to read on from", async () => {
  const { run } = withConnect(functions, {
    body: { cursors: null, items: [], limit: 20, next: null },
    status: 200,
  });
  const result = await run(call(listRecentlyPlayed, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { next_before: null, played: [] });
});

test("what is played most is asked for in Spotify's words for how long", async () => {
  const tracks = withConnect(functions, {
    body: page([track("t1")]),
    status: 200,
  });
  const topTracks = await tracks.run(call(listTopTracks, {}));
  await tracks.run(call(listTopTracks, { limit: 5, over: "four_weeks" }));
  assert.equal(tracks.sent[0]?.path, "/v1/me/top/tracks");
  assert.deepEqual(
    tracks.sent.map(({ query }) => query),
    [{ time_range: "medium_term" }, { limit: "5", time_range: "short_term" }]
  );
  assert.ok(topTracks._tag === "Success");
  assert.deepEqual(topTracks.success, {
    next_offset: null,
    total: 1,
    tracks: [TRACK],
  });

  const artists = withConnect(functions, { body: page([artist]), status: 200 });
  const topArtists = await artists.run(call(listTopArtists, { over: "year" }));
  assert.equal(artists.sent[0]?.path, "/v1/me/top/artists");
  assert.deepEqual(artists.sent[0]?.query, { time_range: "long_term" });
  assert.ok(topArtists._tag === "Success");
  assert.deepEqual(topArtists.success, {
    artists: [ARTIST],
    next_offset: null,
    total: 1,
  });
});

test("seeking sends the place in milliseconds, on the device given", async () => {
  const { run, sent } = withConnect(functions, { body: null, status: 204 });
  const result = await run(
    call(seek, { device_id: "d1", position_ms: 25_000 })
  );
  assert.deepEqual(sent, [
    {
      method: "PUT",
      path: "/v1/me/player/seek",
      query: { device_id: "d1", position_ms: "25000" },
      service: "spotify",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { accepted: true });
});

test("an account from before the new rights is sent to sign in, and Spotify is not asked", async () => {
  const { run, sent } = withConnect(
    functions,
    { body: null, status: 200 },
    spotify.auth.scopes
  );
  const failures = [
    await run(call(listSavedTracks, {})),
    await run(call(listSavedAlbums, {})),
    await run(call(listSavedShows, {})),
    await run(call(listSavedEpisodes, {})),
    await run(call(listFollowedArtists, {})),
    await run(call(listRecentlyPlayed, {})),
    await run(call(listTopTracks, {})),
    await run(call(listTopArtists, {})),
    await run(call(checkLibrary, { uris: ["spotify:track:t1"] })),
    await run(call(checkLibrary, { uris: ["spotify:artist:a1"] })),
  ].map((result) => (result._tag === "Failure" ? result.failure : undefined));
  assert.deepEqual(
    failures.map((failure) =>
      failure?._tag === "SignInRequired"
        ? /grant (?<scopes>[\w -]+), which/u.exec(failure.reason)?.groups
            ?.scopes
        : failure?._tag
    ),
    [
      "user-library-read",
      "user-library-read",
      "user-library-read",
      "user-library-read",
      "user-follow-read",
      "user-read-recently-played",
      "user-top-read",
      "user-top-read",
      "user-library-read",
      "user-follow-read",
    ]
  );
  assert.ok(
    failures.every(
      (failure) =>
        failure?._tag === "SignInRequired" && failure.sign_in_url !== ""
    )
  );
  assert.deepEqual(sent, []);
});

test("what every account may do needs no new sign-in", async () => {
  const { run, sent } = withConnect(
    functions,
    ({ method }) => ({ body: method === "GET" ? [true] : null, status: 200 }),
    spotify.auth.scopes
  );
  const saved = await run(call(saveToLibrary, { uris: ["spotify:track:t1"] }));
  const playlist = await run(
    call(checkLibrary, { uris: ["spotify:playlist:p1"] })
  );
  assert.ok(saved._tag === "Success" && playlist._tag === "Success");
  assert.equal(sent.length, 2);
});

test("Spotify's refusal reaches the caller as its status, without its words", async () => {
  const { run } = withConnect(functions, {
    body: { error: { message: "Insufficient client scope", status: 403 } },
    status: 403,
  });
  const read = await run(call(listSavedTracks, {}));
  const write = await run(call(saveToLibrary, { uris: ["spotify:track:t1"] }));
  assert.ok(read._tag === "Failure" && write._tag === "Failure");
  assert.deepEqual(refusedWith(read.failure), { code: "other", status: 403 });
  assert.deepEqual(refusedWith(write.failure), { code: "other", status: 403 });
  assert.ok(!JSON.stringify(read.failure).includes("Insufficient"));
});

test("exactly the functions that change nothing are read-only, and only those are open to agents", async () => {
  const exported: readonly unknown[] = Object.values(
    await import("../src/contracts.ts")
  );
  const contracts = exported.filter(
    (value): value is { id: string; readOnly?: boolean } =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string" &&
      value.id.startsWith("spotify::")
  );
  const permissions = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const open = permissions
    .split("\n")
    .flatMap(
      (line) => /^ {2}- (?<id>spotify::\S+)$/u.exec(line)?.groups?.id ?? []
    );
  const reads = contracts.filter(({ readOnly }) => readOnly === true);
  assert.deepEqual(open.toSorted(), reads.map(({ id }) => id).toSorted());
});

test("every field a removal from the library takes changes its line", async () => {
  const { run } = withConnect(functions, { body: null, status: 200 });
  const one = { name_now: "Karma Police", uri: "spotify:track:t1" };
  assert.deepEqual(
    await unshownFields({
      contract: removeFromLibrary,
      crowd: { items: [{ ...one, name_now: "Road trip ".repeat(40) }] },
      held: {
        "items[].uri": "name_now, which has to be what Spotify calls it",
      },
      lineOf: async (input) => {
        const line = await run(
          call(describeRemoveFromLibrary, { arguments: input })
        );
        assert.ok(line._tag === "Success", JSON.stringify(line));
        return line.success.summary;
      },
      plain: { items: [one] },
      samples: [
        { account: "work" },
        { items: [{ ...one, name_now: "Airbag" }] },
        { items: [one, { ...one, name_now: "Airbag" }] },
      ],
    }),
    []
  );
});
