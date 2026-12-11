// The providers the watching layer finds, on connect's stand-in: what they ask YouTube for, what
// they make of its answers, and how they fail. No engine, no connect, no YouTube.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { NotOffered, NotPossible, ServiceFailed } from "watching/backend";

import { watching } from "../src/contracts.ts";
import {
  entry,
  noContent,
  ok,
  page,
  playlist,
  resourceOf,
  standIn,
  video,
  failure,
  success,
} from "./fixtures.ts";

await test("lists are Liked videos, Watch later, and the person's playlists across pages", async () => {
  const { run, sent } = standIn((request) =>
    ok(
      request.query?.pageToken === undefined
        ? page([playlist("PL1", 3)], "next")
        : page([playlist("PL2", 0)])
    )
  );
  const { account, lists, next_cursor } = success(
    await run(call(watching.lists, { account: "personal" }))
  );
  assert.equal(account, "personal");
  assert.equal(next_cursor, null);
  assert.deepEqual(
    lists.map(({ editable, id, kind }) => `${id}:${kind}:${editable}`),
    [
      "LL:liked:true",
      "WL:watch_later:false",
      "PL1:playlist:true",
      "PL2:playlist:true",
    ]
  );
  assert.deepEqual(lists[2], {
    count: 3,
    editable: true,
    id: "PL1",
    kind: "playlist",
    name: "Playlist PL1",
    service: "youtube",
    url: "https://www.youtube.com/playlist?list=PL1",
  });
  assert.deepEqual(sent[0], {
    account: "personal",
    method: "GET",
    path: "/youtube/v3/playlists",
    query: { maxResults: "48", mine: "true", part: "snippet,contentDetails" },
    service: "youtube",
  });
  assert.equal(sent[1]?.query?.pageToken, "next");
});

await test("lists page by limit, with Liked and Watch later on the first page only, and name the default account", async () => {
  const { run, sent } = standIn((request) =>
    ok(
      page(
        [playlist(`${request.query?.pageToken ?? "p0"}-A`)],
        `${request.query?.pageToken ?? "p0"}+`
      )
    )
  );
  const first = success(await run(call(watching.lists, { limit: 4 })));
  assert.equal(first.account, "work");
  assert.deepEqual(
    first.lists.map(({ id }) => id),
    ["LL", "WL", "p0-A", "p0+-A"]
  );
  assert.deepEqual(
    sent.map(({ query }) => query?.maxResults),
    ["2", "1"]
  );
  assert.equal(first.next_cursor, "p0++");
  const second = success(
    await run(
      call(watching.lists, { cursor: first.next_cursor ?? "", limit: 4 })
    )
  );
  assert.deepEqual(second.lists.map(({ id }) => id).slice(0, 1), ["p0++-A"]);
  assert.ok(!second.lists.some(({ id }) => id === "LL"));
});

await test("a playlist's items carry when they were added, and length from the videos' details", async () => {
  const { run, sent } = standIn((request) =>
    resourceOf(request) === "playlistItems"
      ? ok(
          page(
            [entry("e1", "v1"), entry("e2", undefined), entry("e3", "v3")],
            "p2"
          )
        )
      : ok(
          page([
            video("v1", { duration: "PT1H2M3S" }),
            video("v3", { live: "live" }),
          ])
        )
  );
  const result = success(
    await run(
      call(watching.listItems, { cursor: "p1", limit: 120, list: "PL1" })
    )
  );
  assert.deepEqual(sent[0]?.query, {
    maxResults: "50",
    pageToken: "p1",
    part: "snippet,contentDetails",
    playlistId: "PL1",
  });
  assert.deepEqual(sent[1]?.query, {
    id: "v1,v3",
    part: "snippet,contentDetails",
  });
  assert.equal(result.next_cursor, "p2");
  assert.deepEqual(result.entries[0], {
    added_at: "2026-12-05T08:00:00Z",
    item: {
      channel: { id: "UCchannel1", name: "A Channel" },
      duration_seconds: 3723,
      id: "v1",
      kind: "video",
      plays_in: "YouTube",
      published_at: "2026-12-01T10:00:00Z",
      service: "youtube",
      thumbnail: "https://i.ytimg.com/vi/x/hqdefault.jpg",
      title: "Video v1",
      url: "https://www.youtube.com/watch?v=v1",
    },
  });
  assert.equal(
    result.entries.length,
    2,
    "an entry without a video is left out"
  );
  assert.equal(result.entries[1]?.item.kind, "stream");
  assert.equal(result.entries[1]?.item.live, true);
});

await test("Liked videos are read with myRating=like", async () => {
  const { run, sent } = standIn(() => ok(page([video("v9")])));
  const result = success(
    await run(call(watching.listItems, { limit: 5, list: "LL" }))
  );
  assert.deepEqual(sent[0]?.query, {
    maxResults: "5",
    myRating: "like",
    part: "snippet,contentDetails",
  });
  assert.equal(result.entries[0]?.item.id, "v9");
  assert.equal(result.next_cursor, null);
});

await test("Watch later and the history are refused with the web session route, without asking YouTube", async () => {
  const { run, sent } = standIn(() => ok(page([])));
  const refusals = await Promise.all(
    ["WL", "HL"].flatMap((list) => [
      run(call(watching.listItems, { list })),
      run(call(watching.addToList, { item_id: "v1", list })),
      run(call(watching.removeFromList, { item_id: "v1", list })),
    ])
  );
  // Every one waits on the web sessions route but adding to the history, which only playing does.
  const refused = refusals.map((result) => failure(result));
  assert.deepEqual(
    refused.map((each) => {
      if (each instanceof NotPossible) {
        return "not possible";
      }
      assert.ok(each instanceof NotOffered);
      return each.route.startsWith("the signed-in web sessions")
        ? "web"
        : each.route;
    }),
    ["web", "web", "web", "web", "not possible", "web"]
  );
  assert.match(
    refused[5]?.message ?? "",
    /removing a video from the watch history/u
  );
  assert.deepEqual(sent, []);
});

await test("adding to a playlist inserts an entry as YouTube (changes); adding to Liked likes it", async () => {
  const { run, sent } = standIn((request) =>
    request.method === "GET" ? ok(page([])) : ok({ id: "new" })
  );
  success(
    await run(
      call(watching.addToList, {
        account: "personal",
        item_id: "v1",
        list: "PL1",
      })
    )
  );
  success(await run(call(watching.addToList, { item_id: "v2", list: "LL" })));
  assert.deepEqual(sent.shift()?.query, {
    maxResults: "1",
    part: "snippet,contentDetails",
    playlistId: "PL1",
    videoId: "v1",
  });
  assert.deepEqual(sent, [
    {
      account: "personal",
      body: {
        snippet: {
          playlistId: "PL1",
          resourceId: { kind: "youtube#video", videoId: "v1" },
        },
      },
      method: "POST",
      path: "/youtube/v3/playlistItems",
      query: { part: "snippet" },
      service: "youtube-manage",
    },
    {
      method: "POST",
      path: "/youtube/v3/videos/rate",
      query: { id: "v2", rating: "like" },
      service: "youtube-manage",
    },
  ]);
});

await test("adding a video already on the playlist leaves it there once", async () => {
  const { run, sent } = standIn(ok(page([entry("e1", "v1")])));
  success(await run(call(watching.addToList, { item_id: "v1", list: "PL1" })));
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET"]
  );
});

await test("removing from a playlist removes every entry of the video; from Liked takes the like back", async () => {
  const { run, sent } = standIn((request) => {
    if (resourceOf(request) === "videos/getRating") {
      return ok({ items: [{ rating: "like", videoId: "v2" }] });
    }
    return request.method === "GET"
      ? ok(page([entry("e1", "v1"), entry("e7", "v1")]))
      : noContent;
  });
  success(
    await run(call(watching.removeFromList, { item_id: "v1", list: "PL1" }))
  );
  assert.deepEqual(sent[0]?.query, {
    maxResults: "50",
    part: "snippet,contentDetails",
    playlistId: "PL1",
    videoId: "v1",
  });
  assert.deepEqual(
    sent
      .slice(1)
      .map(({ method, query, service }) => `${service} ${method} ${query?.id}`),
    ["youtube-manage DELETE e1", "youtube-manage DELETE e7"]
  );
  success(
    await run(call(watching.removeFromList, { item_id: "v2", list: "LL" }))
  );
  assert.deepEqual(sent.at(-1)?.query, { id: "v2", rating: "none" });
});

await test("taking a disliked video off Liked videos is not_found, and the dislike stays", async () => {
  const { run, sent } = standIn(
    ok({ items: [{ rating: "dislike", videoId: "v3" }] })
  );
  const refused = failure(
    await run(call(watching.removeFromList, { item_id: "v3", list: "LL" }))
  );
  assert.ok(refused instanceof ServiceFailed);
  assert.equal(refused.code, "not_found");
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    ["GET /youtube/v3/videos/getRating"]
  );
});

await test("removing a video that is not on the playlist is not_found, and nothing is deleted", async () => {
  const { run, sent } = standIn(() => ok(page([])));
  const refused = failure(
    await run(call(watching.removeFromList, { item_id: "v1", list: "PL1" }))
  );
  assert.ok(refused instanceof ServiceFailed);
  assert.equal(refused.code, "not_found");
  assert.equal(sent.length, 1);
});

await test("a list id that names something every object has is still just a playlist", async () => {
  const { run, sent } = standIn(() => ok(page([])));
  const result = success(
    await run(call(watching.listItems, { list: "constructor" }))
  );
  assert.deepEqual(result, { account: "work", entries: [], next_cursor: null });
  assert.equal(sent[0]?.query?.playlistId, "constructor");
});
