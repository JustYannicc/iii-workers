// Who can open and change a playlist: nothing is sent without the person's approval of exactly that call, nothing
// is changed when the id names something else than they read, and what goes to Spotify once both
// hold; and the same for taking somebody else's out of the library. No engine, no gate, no Spotify.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  describeRemoveFollowedPlaylist,
  describeSetPlaylistAccess,
  NotWhatWasApproved,
  OtherAccess,
  removeFollowedPlaylist,
  setPlaylistAccess,
} from "../src/contracts.ts";
import { fromSession, gate, SESSION, standIn } from "./change.ts";
import { changes } from "./changes.ts";
import { page, playlistAnswer } from "./fixtures.ts";

for (const one of changes) {
  test(`${one.name} sends nothing the person said no to`, async () => {
    assert.deepEqual(await one.denied(), { failure: "not_allowed", sent: [] });
  });

  test(`${one.name} changes nothing when the id names something else than the person read`, async () => {
    const { failure, said, sent } = await one.elsewhere();
    assert.equal(failure, "NotWhatWasApproved");
    // A failure ends up in traces: it never holds the name the person read.
    assert.ok(!said.includes("Pitbull"), said);
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  });

  test(`${one.name} runs once when the person approved it`, async () => {
    const { answer, failure, sent } = await one.approved();
    assert.deepEqual(answer, one.expected.answer);
    assert.equal(failure, "allow_used");
    assert.deepEqual(
      sent.findLast(({ method }) => method === "PUT")?.body,
      one.expected.body
    );
    assert.ok(sent.every(({ account }) => account === "personal"));
  });

  test(`${one.name} hands Spotify's refusal on without its words`, async () => {
    assert.deepEqual(await one.refused(), { code: "other", status: 403 });
  });

  test(`${one.name} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });
}

const input = {
  access: "private",
  access_now: "public",
  id: "p1",
  name_now: "Playlist p1",
} as const;

test("nothing is changed when it is open to others than the person read", async () => {
  gate.clear();
  gate.allow(setPlaylistAccess, input, SESSION);
  const { run, sent } = standIn({ body: playlistAnswer("p1"), status: 200 });
  const result = await run(call(setPlaylistAccess, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotWhatWasApproved");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

for (const [what, after, access] of [
  ["stays public", 200, "public"],
  ["cannot be read again", 500, "unknown"],
] as const) {
  test(`a playlist that ${what} is not reported as private`, async () => {
    gate.clear();
    gate.allow(setPlaylistAccess, input, SESSION);
    let changed = false;
    const { run, sent } = standIn(({ method }) => {
      changed ||= method === "PUT";
      return {
        body: { ...playlistAnswer("p1"), public: true },
        status: changed && method === "GET" ? after : 200,
      };
    });
    const result = await run(call(setPlaylistAccess, input, fromSession));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof OtherAccess,
      JSON.stringify(result)
    );
    assert.equal(result.failure.access, access);
    assert.equal(result.failure.made, false);
    assert.match(result.failure.message, /p1 was sent, but Spotify/u);
    assert.equal(sent.filter(({ method }) => method === "PUT").length, 1);
  });
}

/** Spotify with a public playlist that a first change makes private, and the second as `second` says. */
const byWayOfPrivate = (second: number) => {
  let sentSoFar = 0;
  return standIn(({ method }) => {
    if (method === "PUT") {
      sentSoFar += 1;
      return { body: null, status: sentSoFar === 1 ? 200 : second };
    }
    const now = [
      { public: true },
      { public: false },
      { collaborative: true, public: false },
    ][second === 200 ? sentSoFar : Math.min(sentSoFar, 1)];
    return { body: { ...playlistAnswer("p1"), ...now }, status: 200 };
  });
};
const across = { ...input, access: "collaborative" } as const;

test("a public playlist becomes collaborative by way of private", async () => {
  gate.clear();
  gate.allow(setPlaylistAccess, across, SESSION);
  const { run, sent } = byWayOfPrivate(200);
  const result = await run(call(setPlaylistAccess, across, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    sent.flatMap(({ body, method }) => (method === "PUT" ? [body] : [])),
    [
      { collaborative: false, public: false },
      { collaborative: true, public: false },
    ]
  );
});

test("one that stays private on the way says that it is private now", async () => {
  gate.clear();
  gate.allow(setPlaylistAccess, across, SESSION);
  const { run } = byWayOfPrivate(403);
  const result = await run(call(setPlaylistAccess, across, fromSession));
  assert.ok(result._tag === "Failure" && result.failure instanceof OtherAccess);
  assert.equal(result.failure.access, "private");
  assert.match(result.failure.message, /Spotify says that it is private/u);
});

test("a playlist Spotify says nothing of cannot be set", async () => {
  gate.clear();
  const unsaid = { ...input, access_now: "private", access: "public" } as const;
  gate.allow(setPlaylistAccess, unsaid, SESSION);
  const { run, sent } = standIn({
    body: { ...playlistAnswer("p1"), public: null },
    status: 200,
  });
  const result = await run(call(setPlaylistAccess, unsaid, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotWhatWasApproved");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

/** Where the gate cuts the line. */
const SHOWN = 256;
const LONG = {
  accents: `a${"\u0301".repeat(300)}`,
  control: "\u0001".repeat(300),
  turning: "\u202E".repeat(300),
  words: "Road trip ".repeat(40),
};

for (const [kind, long] of Object.entries(LONG)) {
  for (const [access_now, access] of [
    ["collaborative", "public"],
    ["public", "collaborative"],
    ["public", "private"],
  ] as const) {
    test(`the line fits what the gate shows, from ${access_now} to ${access}: ${kind}`, async () => {
      const { run } = standIn({ body: null, status: 200 });
      const line = await run(
        call(describeSetPlaylistAccess, {
          arguments: {
            access,
            access_now,
            // The longest name connect takes.
            account: "a".repeat(32),
            id: "37i9dQZF1DXcBWIGoYBM5M",
            name_now: long,
          },
        })
      );
      assert.ok(line._tag === "Success");
      const { summary } = line.success;
      assert.ok(summary.length <= SHOWN, `${summary.length}: ${summary}`);
      assert.match(
        summary,
        /no longer .*\. Spotify playlist ".*…" \([\d,]+ characters\)\. As account "a{32}"/u
      );
      assert.doesNotMatch(summary, /[\p{Cc}\u202E]/u);
    });
  }
}

const followed = { id: "p1", name_now: "Playlist p1" };
/** Spotify with that playlist of this person; the stand-in's own account is "1". */
const spotifyOf = (owner: string) =>
  standIn(({ method }) => ({
    body:
      method === "GET"
        ? { ...playlistAnswer("p1"), owner: { display_name: null, id: owner } }
        : null,
    status: 200,
  }));

test("somebody else's playlist is taken out of the library once the person approved it", async () => {
  gate.clear();
  const { run, sent } = spotifyOf("somebody");
  const before = await run(call(removeFollowedPlaylist, followed, fromSession));
  assert.ok(before._tag === "Failure");
  assert.equal(before.failure._tag, "NeedsPersonApproval");
  assert.deepEqual(sent, []);
  gate.allow(removeFollowedPlaylist, followed, SESSION);
  const result = await run(call(removeFollowedPlaylist, followed, fromSession));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, { id: "p1" });
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/playlists/p1",
    "DELETE /v1/me/library?uris=spotify%3Aplaylist%3Ap1",
  ]);
});

for (const [what, owner, name_now] of [
  ["one called otherwise", "somebody", "Focus"],
  ["one of the person's own", "1", "Playlist p1"],
] as const) {
  test(`approved for a playlist it is not, nothing is removed: ${what}`, async () => {
    gate.clear();
    const asked = { ...followed, name_now };
    gate.allow(removeFollowedPlaylist, asked, SESSION);
    const { run, sent } = spotifyOf(owner);
    const result = await run(call(removeFollowedPlaylist, asked, fromSession));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.ok(sent.every(({ method }) => method === "GET"));
  });
}

/** Spotify that lets nobody read a playlist, and what the person's own list, two pages of it, says. */
const unread = (listed: Schema.Json, status = 404) =>
  standIn(({ method, path, query }) => {
    if (path === "/v1/playlists/{id}" || path === "/v1/playlists/p1") {
      return { body: null, status };
    }
    if (method !== "GET") {
      return { body: null, status: 200 };
    }
    const answer =
      Number(query?.offset) === 0
        ? page([playlistAnswer("p0"), null], { next: "the second page" })
        : page([listed], { offset: 2 });
    return { body: answer, status: 200 };
  });
const LISTED = {
  id: "p1",
  name: "Playlist p1",
  owner: { display_name: "Spotify", id: "spotify" },
};
const LOOKED = [
  "GET /v1/playlists/p1",
  "GET /v1/me/playlists?limit=50&offset=0",
  "GET /v1/me/playlists?limit=50&offset=2",
];

for (const [what, listed, name_now, status] of [
  ["named in the person's own list", LISTED, "Playlist p1", 404],
  ["named nowhere", { ...LISTED, id: "p2" }, null, 404],
  ["listed without a name", { ...LISTED, name: null }, null, 403],
  ["listed without an owner", { ...LISTED, owner: null }, null, 404],
] as const) {
  test(`a playlist Spotify does not let apps read is removed once the person approved it: ${what}`, async () => {
    gate.clear();
    const asked = { id: "p1", name_now };
    gate.allow(removeFollowedPlaylist, asked, SESSION);
    const { run, sent } = unread(listed, status);
    const result = await run(call(removeFollowedPlaylist, asked, fromSession));
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(sent.map(wentTo), [
      ...LOOKED,
      "DELETE /v1/me/library?uris=spotify%3Aplaylist%3Ap1",
    ]);
  });
}

for (const [what, listed, name_now] of [
  ["Spotify names it by then", LISTED, null],
  ["it is named no more", { ...LISTED, name: null }, "Playlist p1"],
  [
    "it is the person's own, unnamed",
    { ...LISTED, name: null, owner: { id: "1" } },
    null,
  ],
] as const) {
  test(`nothing is removed when the playlist is not what the person read about: ${what}`, async () => {
    gate.clear();
    const asked = { id: "p1", name_now };
    gate.allow(removeFollowedPlaylist, asked, SESSION);
    const { run, sent } = unread(listed);
    const result = await run(call(removeFollowedPlaylist, asked, fromSession));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.deepEqual(sent.map(wentTo), LOOKED);
  });
}

for (const [what, second, tag] of [
  [
    "Spotify refuses the second page",
    { body: null, status: 429 },
    "ServiceRefused",
  ],
  [
    "Spotify fails at the second page",
    { body: null, status: 503 },
    "ServiceRefused",
  ],
  [
    "an empty page says that more follow",
    { body: page([], { next: "the third page", offset: 2 }), status: 200 },
    "UnexpectedAnswer",
  ],
] as const) {
  test(`a list that is not read to its end leaves the playlist where it is: ${what}`, async () => {
    gate.clear();
    const asked = { id: "p1", name_now: null };
    gate.allow(removeFollowedPlaylist, asked, SESSION);
    const { run, sent } = standIn(({ path, query }) => {
      if (path !== "/v1/me/playlists") {
        return { body: null, status: 404 };
      }
      return Number(query?.offset) === 0
        ? {
            body: page([playlistAnswer("p0"), null], {
              next: "the second page",
            }),
            status: 200,
          }
        : second;
    });
    const result = await run(call(removeFollowedPlaylist, asked, fromSession));
    assert.ok(result._tag === "Failure", JSON.stringify(result));
    assert.equal(result.failure._tag, tag);
    assert.deepEqual(sent.map(wentTo), LOOKED);
  });
}

test("a Spotify that cannot answer is no playlist without a name", async () => {
  gate.clear();
  const asked = { id: "p1", name_now: null };
  gate.allow(removeFollowedPlaylist, asked, SESSION);
  const { run, sent } = unread(LISTED, 400);
  const result = await run(call(removeFollowedPlaylist, asked, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "ServiceRefused");
  assert.deepEqual(sent.map(wentTo), ["GET /v1/playlists/p1"]);
});

test("the line for a playlist without a name has its address, whole", async () => {
  const line = await standIn({ body: null, status: 200 }).run(
    call(describeRemoveFollowedPlaylist, {
      arguments: {
        account: "work",
        id: "37i9dQZF1DXcBWIGoYBM5M",
        name_now: null,
      },
    })
  );
  assert.ok(line._tag === "Success", JSON.stringify(line));
  assert.equal(
    line.success.summary,
    'Take a Spotify playlist out of your library that Spotify won\'t name to apps: "open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M". It may not come back. As account "work"'
  );
});

for (const name_now of [
  "Focus",
  "Road trip ".repeat(40),
  "\u202E".repeat(300),
]) {
  test(`the line for somebody else's playlist says that it may not come back: ${name_now.length}`, async () => {
    const line = await standIn({ body: null, status: 200 }).run(
      call(describeRemoveFollowedPlaylist, {
        arguments: { account: "a".repeat(32), id: "p1", name_now },
      })
    );
    assert.ok(line._tag === "Success", JSON.stringify(line));
    const { summary } = line.success;
    assert.ok(summary.length <= 256, summary);
    assert.match(
      summary,
      /^Take the Spotify playlist ".*"(?: \([\d,]+ characters\))? out of your library\. It is somebody else's: Spotify does not give it back, and a private one may not open for you again\. As account "a{32}"/u
    );
  });
}

test("every field removing somebody else's playlist takes changes its line", async () => {
  const { run } = standIn({ body: null, status: 200 });
  assert.deepEqual(
    await unshownFields({
      contract: removeFollowedPlaylist,
      crowd: { name_now: "Road trip ".repeat(40) },
      held: {
        id: "name_now, which has to be that playlist's; the line has the id when there is room",
      },
      lineOf: async (asked) => {
        const line = await run(
          call(describeRemoveFollowedPlaylist, { arguments: asked })
        );
        assert.ok(line._tag === "Success", JSON.stringify(line));
        return line.success.summary;
      },
      plain: followed,
      samples: [{ account: "work" }, { name_now: "Focus" }, { name_now: null }],
    }),
    []
  );
});
