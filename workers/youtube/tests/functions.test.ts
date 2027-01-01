// The worker's own functions on connect's stand-in: search, videos and their rating, playlists,
// subscribing, and the history only another route reaches.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  getVideos,
  NoChannel,
  NotOffered,
  rate,
  removeFromHistory,
  search,
  ServiceRefused,
  subscribe,
  unsubscribe,
  updatePlaylist,
  watching,
} from "../src/contracts.ts";
import {
  noContent,
  ok,
  page,
  playlist,
  resourceOf,
  standIn,
  subscription,
  video,
  success,
  entry,
} from "./fixtures.ts";

/** A call as the agent harness releases it, in the session the person allowed it in. */
const fromSession = { metadata: { __harness_session: "s_1" } };

test("search asks for videos, the setting's number unless given, and fills in their length", async () => {
  const { run, sent } = standIn((request) =>
    resourceOf(request) === "search"
      ? ok(
          page([
            {
              id: { kind: "youtube#video", videoId: "v1" },
              snippet: { title: "Video v1" },
            },
          ])
        )
      : ok(page([video("v1", { duration: "PT2M" })]))
  );
  const found = success(await run(call(search, { query: "lofi" })));
  assert.deepEqual(sent[0], {
    method: "GET",
    path: "/youtube/v3/search",
    query: { maxResults: "10", part: "snippet", q: "lofi", type: "video" },
    service: "youtube",
  });
  assert.deepEqual(
    found.items.map(({ duration_seconds, id }) => `${id}:${duration_seconds}`),
    ["v1:120"]
  );
  assert.equal(found.left_out, 0);
  assert.equal(found.next_cursor, null);
});

test("search carries the page token past hits with no id or matching details", async () => {
  const { run, sent } = standIn((request) => {
    if (resourceOf(request) === "search") {
      return request.query?.pageToken === "next"
        ? ok(page(["a", "b", "c", "d"].map((videoId) => ({ id: { videoId } }))))
        : ok(
            page(
              [
                {},
                { id: { videoId: "" } },
                { id: { videoId: "gone" } },
                { id: { videoId: "kept" } },
              ],
              "next"
            )
          );
    }
    return ok(
      page(
        request.query?.id === "gone,kept"
          ? [video("kept")]
          : ["d", "c", "b", "a"].map((id) => video(id))
      )
    );
  });
  const input = { limit: 4, query: "music" };
  const first = success(await run(call(search, input)));
  assert.equal(first.left_out, 3);
  assert.deepEqual(
    first.items.map(({ id }) => id),
    ["kept"]
  );
  assert.equal(first.next_cursor, "next");
  const last = success(
    await run(call(search, { ...input, cursor: first.next_cursor }))
  );
  assert.deepEqual(sent[2]?.query, { ...sent[0]?.query, pageToken: "next" });
  assert.deepEqual(
    last.items.map(({ id }) => id),
    ["a", "b", "c", "d"]
  );
  assert.equal(last.left_out, 0);
  assert.equal(last.next_cursor, null);
});

test("a refused search cursor never falls back to the first page", async () => {
  const accepts = Schema.is(search.input);
  assert.equal(accepts({ cursor: "", query: "music" }), false);
  assert.equal(accepts({ cursor: " ", query: "music" }), false);
  const { run, sent } = standIn({
    body: { error: { errors: [{ reason: "invalidPageToken" }] } },
    status: 400,
  });
  const refused = await run(
    call(search, { cursor: "expired", query: "music" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof ServiceRefused
  );
  assert.deepEqual(
    sent.map(({ query }) => query?.pageToken),
    ["expired"]
  );
});

test("missing videos and unanswered ratings are separate from an explicit lack of a rating", async () => {
  const { run } = standIn((request) =>
    resourceOf(request) === "videos/getRating"
      ? ok({
          items: [
            { rating: "like", videoId: "v1" },
            { rating: "unspecified", videoId: "v2" },
            { rating: "none", videoId: "v3" },
            { rating: "like", videoId: "gone" },
            { videoId: "v5" },
          ],
        })
      : ok(page(["v5", "v4", "v3", "v1", "v2"].map((id) => video(id))))
  );
  const { missing_ids, videos } = success(
    await run(
      call(getVideos, {
        ids: ["v1", "gone", "v2", "v3", "lost", "v4", "v5", "gone"],
      })
    )
  );
  assert.deepEqual(missing_ids, ["gone", "lost", "gone"]);
  assert.deepEqual(
    videos.map(({ item, ...rest }) => ({ id: item.id, ...rest })),
    [
      { id: "v1", rating: "like" },
      { id: "v2", rating: "none" },
      { id: "v3", rating: "none" },
      { id: "v4" },
      { id: "v5" },
    ]
  );
});

test("all 50 videos can come back even when YouTube answers no ratings", async () => {
  const ids = Array.from({ length: 50 }, (_, i) => `v${i}`);
  const { run } = standIn((request) =>
    resourceOf(request) === "videos/getRating"
      ? ok({})
      : ok(page(ids.map((id) => video(id))))
  );
  const result = success(await run(call(getVideos, { ids })));
  assert.deepEqual(result.missing_ids, []);
  assert.deepEqual(
    result.videos.map(({ item }) => item.id),
    ids
  );
  assert.ok(result.videos.every((one) => !("rating" in one)));
});

test("rating sends videos.rate as YouTube (changes), once the person allowed it", async () => {
  const { approvals, run, sent } = standIn((request) =>
    request.method === "GET"
      ? ok(page([{ id: "v1", snippet: { title: "Mine" } }]))
      : noContent
  );
  const rating = {
    account: "personal",
    id: "v1",
    rating: "dislike" as const,
    title: "Mine",
  };
  approvals.allow(rate, rating, "s_1");
  success(await run(call(rate, rating, fromSession)));
  assert.deepEqual(sent.slice(1), [
    {
      account: "personal",
      method: "POST",
      path: "/youtube/v3/videos/rate",
      query: { id: "v1", rating: "dislike" },
      service: "youtube-manage",
    },
  ]);
});

test("a playlist is made private unless told otherwise", async () => {
  const { checks, run, sent } = standIn(ok(playlist("PLnew", 0)));
  const made = success(await run(call(createPlaylist, { title: "Later" })));
  assert.equal(checks.length, 1, "the channel is checked first");
  assert.deepEqual(sent[0]?.body, {
    snippet: { title: "Later" },
    status: { privacyStatus: "private" },
  });
  assert.equal(made.id, "PLnew");
});

test("renaming a playlist keeps its description, tags, language and privacy", async () => {
  const current = {
    ...playlist("PL1"),
    snippet: {
      defaultLanguage: "en",
      description: "Kept",
      tags: ["focus"],
      title: "Old",
    },
  };
  const { run, sent } = standIn((request) =>
    request.method === "GET"
      ? ok(page([current]))
      : ok({ ...current, snippet: { description: "Kept", title: "New" } })
  );
  const renamed = success(
    await run(call(updatePlaylist, { id: "PL1", title: "New" }))
  );
  assert.deepEqual(sent[1]?.body, {
    id: "PL1",
    snippet: {
      defaultLanguage: "en",
      description: "Kept",
      tags: ["focus"],
      title: "New",
    },
    status: { privacyStatus: "private" },
  });
  assert.equal(sent[1]?.method, "PUT");
  assert.equal(renamed.name, "New");
});

test("renaming a playlist YouTube does not find is a 404, and nothing is sent", async () => {
  const { run, sent } = standIn(ok(page([])));
  const result = await run(call(updatePlaylist, { id: "PLx", title: "New" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 404);
  assert.equal(sent.length, 1);
});

test("reading a playlist says its name, who can see it and how much is on it", async () => {
  const { run, sent } = standIn(
    ok(
      page([
        {
          contentDetails: { itemCount: 3 },
          id: "PL1",
          snippet: { title: "Later" },
          status: { privacyStatus: "unlisted" },
        },
      ])
    )
  );
  const found = success(await run(call(getPlaylist, { id: "PL1" })));
  assert.equal(found.name, "Later");
  assert.equal(found.privacy, "unlisted");
  assert.equal(found.count, 3);
  assert.deepEqual(sent[0]?.query, {
    id: "PL1",
    part: "snippet,status,contentDetails",
  });
  const unsaid = standIn(
    ok(page([{ id: "PL1", snippet: { title: "Later" } }]))
  );
  const result = await unsaid.run(call(getPlaylist, { id: "PL1" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
});

test("subscribing and unsubscribing are by channel; unsubscribing finds the subscription first", async () => {
  const { approvals, checks, run, sent } = standIn((request) => {
    if (request.method === "DELETE") {
      return noContent;
    }
    if (request.method !== "GET") {
      return ok(subscription("UCa"));
    }
    return resourceOf(request) === "channels"
      ? ok(page([{ id: "UCa", snippet: { title: "A channel" } }]))
      : ok(page([{ id: "sub-UCa" }]));
  });
  const subscribing = { channel_id: "UCa", name: "A channel" };
  approvals.allow(subscribe, subscribing, "s_1");
  const made = success(await run(call(subscribe, subscribing, fromSession)));
  assert.equal(made.id, "UCa");
  assert.equal(checks.length, 1);
  // The channel's name is checked first, then the subscription is made.
  const [checked] = sent.splice(0, 1);
  assert.ok(checked !== undefined && resourceOf(checked) === "channels");
  assert.deepEqual(sent[0]?.body, {
    snippet: { resourceId: { channelId: "UCa", kind: "youtube#channel" } },
  });
  sent.length = 0;
  success(await run(call(unsubscribe, { channel_id: "UCa" })));
  assert.deepEqual(sent[0]?.query, {
    forChannelId: "UCa",
    mine: "true",
    part: "id",
  });
  assert.deepEqual(sent[1]?.query, { id: "sub-UCa" });
});

test("removing from the history refuses with the web session route", async () => {
  const { run, sent } = standIn(ok({}));
  const result = await run(call(removeFromHistory, { id: "v1" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.route, /signed-in web sessions/u);
  assert.deepEqual(sent, []);
});

test("making a playlist or subscribing without a YouTube channel fails before any change is sent", async () => {
  const { approvals, checks, run, sent } = standIn(
    ok(page([])),
    {},
    { channel: false }
  );
  const subscribing = { channel_id: "UCa", name: "A channel" };
  approvals.allow(subscribe, subscribing, "s_1");
  for (const result of [
    await run(call(createPlaylist, { title: "Later" })),
    await run(call(subscribe, subscribing, fromSession)),
  ]) {
    assert.ok(result._tag === "Failure" && result.failure instanceof NoChannel);
    assert.match(result.failure.message, /no YouTube channel/u);
  }
  assert.equal(checks.length, 2);
  assert.deepEqual(sent, []);
});

test("without a YouTube channel no change of a playlist or subscription is sent", async () => {
  // Every read answers as if the thing were there, so only the channel check stops the change.
  const { approvals, checks, run, sent } = standIn(
    (request) =>
      request.method === "GET" ? ok(page([entry("e1", "v1")])) : noContent,
    {},
    { channel: false }
  );
  const deleting = {
    id: "PL1",
    name_now: "Later",
    privacy_now: "private",
  } as const;
  approvals.allow(deletePlaylist, deleting, "s_1");
  const refusals = [
    await run(call(updatePlaylist, { id: "PL1", title: "New" })),
    await run(call(deletePlaylist, deleting, fromSession)),
    await run(call(unsubscribe, { channel_id: "UCa" })),
    await run(call(watching.addToList, { item_id: "v1", list: "PL1" })),
    await run(call(watching.removeFromList, { item_id: "v1", list: "PL1" })),
  ];
  for (const result of refusals) {
    assert.ok(result._tag === "Failure", JSON.stringify(result));
    assert.match(result.failure.message, /no YouTube channel/u);
  }
  assert.equal(checks.length, 5);
  assert.deepEqual(
    sent.filter(({ service }) => service === "youtube-manage"),
    []
  );
});

test("renaming a playlist sends its translations back, so YouTube keeps them", async () => {
  const localizations = { de: { description: "Später", title: "Später" } };
  const current = {
    ...playlist("PL1"),
    localizations,
    snippet: { defaultLanguage: "en", description: "", title: "Later" },
  };
  const { run, sent } = standIn((request) =>
    request.method === "GET" ? ok(page([current])) : ok(current)
  );
  success(await run(call(updatePlaylist, { id: "PL1", title: "Later" })));
  assert.equal(sent[0]?.query?.part, "snippet,status,localizations");
  assert.equal(sent[1]?.query?.part, "snippet,status,localizations");
  assert.deepEqual(sent[1]?.body, {
    id: "PL1",
    localizations,
    snippet: { defaultLanguage: "en", description: "", title: "Later" },
    status: { privacyStatus: "private" },
  });
});
