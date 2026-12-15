// What only Twitch has, against a stand-in connect: what each function asks Twitch, and what it
// makes of the answer.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  checkSubscription,
  followedStreams,
  getSchedule,
  listVideos,
  NotOffered,
  searchChannels,
  ServiceRefused,
  setFollowing,
  SignInRequired,
  topCategories,
} from "../src/contracts.ts";
import { twitch as twitchService } from "../src/service.ts";
import {
  ok,
  refused,
  stream,
  twitch,
  video,
  VIEWER,
  alpha,
  beta,
} from "./fixtures.ts";

test("who is live asks for the person's followed streams by their Twitch id, page by page", async () => {
  const { run, sent } = twitch((request) => {
    if (request.query?.after === undefined) {
      // A full page carries a cursor; the next one says who else is live.
      return ok({
        data: Array.from({ length: 100 }, (_, index) =>
          stream(`s${index}`, alpha)
        ),
        pagination: { cursor: "page-2" },
      });
    }
    return ok({
      data: [stream("s0", alpha), stream("t1", beta)],
      pagination: {},
    });
  });
  const result = await run(
    call(followedStreams, { account: "work", limit: 101 })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    sent.map(({ path, query }) => [path, query]),
    [
      ["/helix/streams/followed", { first: "100", user_id: VIEWER }],
      [
        "/helix/streams/followed",
        { after: "page-2", first: "100", user_id: VIEWER },
      ],
    ]
  );
  // A stream seen on both pages is one stream.
  assert.equal(result.success.streams.length, 101);
  assert.deepEqual(result.success.streams.at(-1), {
    category: "Just Chatting",
    channel: { id: "22", login: "beta", name: "Beta" },
    id: "t1",
    started_at: "2026-12-11T18:00:00Z",
    thumbnail:
      "https://static-cdn.jtvnw.net/previews-ttv/live_user_beta-640x360.jpg",
    title: "Beta live",
    url: "https://www.twitch.tv/beta",
    viewers: 10,
  });
});

test("a channel's videos come with their length in seconds and a thumbnail that loads", async () => {
  const { run, sent } = twitch(() =>
    ok({
      // A full page: its cursor leads on.
      data: Array.from({ length: 5 }, (_, index) =>
        video(`90${index}`, alpha, "2026-12-10T10:00:00Z")
      ),
      pagination: { cursor: "next" },
    })
  );
  const result = await run(
    call(listVideos, { channel_id: "11", limit: 5, type: "archive" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.query, {
    first: "5",
    sort: "time",
    type: "archive",
    user_id: "11",
  });
  assert.equal(result.success.next_cursor, "next");
  const [first] = result.success.videos;
  assert.equal(first?.duration_seconds, 3723);
  assert.equal(
    first?.thumbnail,
    "https://static-cdn.jtvnw.net/cf_vods/x/900/thumb/index-0000000000-320x180.jpg"
  );
});

test("a channel id that is not digits never reaches Twitch", async () => {
  const { run, sent } = twitch(() => ok({ data: [] }));
  const result = await run(call(listVideos, { channel_id: "11&user_id=12" }));
  assert.ok(result._tag === "Failure");
  assert.equal(sent.length, 0);
});

test("search finds channels, live or not, and says which are live", async () => {
  const { run, sent } = twitch(() =>
    ok({
      data: [
        {
          broadcaster_language: "en",
          broadcaster_login: "alpha",
          display_name: "Alpha",
          game_id: "1",
          game_name: "Chess",
          id: "11",
          is_live: false,
          started_at: "",
          tag_ids: [],
          tags: [],
          thumbnail_url: "https://example.com/alpha.png",
          title: "",
        },
      ],
      pagination: {},
    })
  );
  const result = await run(
    call(searchChannels, { live_only: false, query: "alp" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.query, {
    first: "20",
    live_only: "false",
    query: "alp",
  });
  assert.deepEqual(result.success, {
    channels: [
      {
        category: "Chess",
        channel: { id: "11", login: "alpha", name: "Alpha" },
        live: false,
        started_at: null,
        thumbnail: "https://example.com/alpha.png",
        title: "",
        url: "https://www.twitch.tv/alpha",
      },
    ],
    next_cursor: null,
  });
});

test("a paid subscription is yes with its tier, no on 404, and unknown on 403", async () => {
  const answers = new Map([
    [
      "11",
      ok({
        data: [
          {
            broadcaster_id: "11",
            broadcaster_login: "alpha",
            broadcaster_name: "Alpha",
            is_gift: true,
            tier: "2000",
          },
        ],
      }),
    ],
    ["22", refused(404, "user has no subscription")],
    ["33", refused(403, "subscription product not available")],
  ]);

  const { run, sent } = twitch(
    (request) =>
      answers.get(request.query?.broadcaster_id ?? "") ??
      refused(400, "unknown")
  );
  const yes = await run(call(checkSubscription, { channel_id: "11" }));
  const no = await run(call(checkSubscription, { channel_id: "22" }));
  const unknown = await run(call(checkSubscription, { channel_id: "33" }));
  assert.deepEqual(sent[0]?.query, { broadcaster_id: "11", user_id: VIEWER });
  assert.ok(
    yes._tag === "Success" &&
      no._tag === "Success" &&
      unknown._tag === "Success"
  );
  assert.deepEqual(yes.success, {
    gift: true,
    subscribed: true,
    tier: "Tier 2",
  });
  assert.deepEqual(no.success, { subscribed: false });
  assert.deepEqual(unknown.success, {
    reason: "Twitch does not show this subscription through its API",
    subscribed: "unknown",
  });
});

test("Twitch's other refusals reach the caller typed, with their status, never Twitch's words", async () => {
  const { run } = twitch(() => refused(400, "The ID in user_id is not valid."));
  const result = await run(call(checkSubscription, { channel_id: "11" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), { code: "other", status: 400 });
  assert.ok(!result.failure.message.includes("user_id"));
});

test("following refuses, naming why and the route it needs, and sends nothing", async () => {
  const { run, sent } = twitch(() => ok({}));
  const result = await run(
    call(setFollowing, {
      channel_id: "11",
      channel_login: "alpha",
      following: true,
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.reason, /took following out of its API in 2021/u);
  assert.match(result.failure.route, /signed-in web sessions route/u);
  assert.equal(sent.length, 0);
});

test("without the subscriptions scope, a paid check asks the person to sign in again and asks Twitch nothing", async () => {
  // Twitch would answer 401, and connect would take the whole sign-in for ended.
  const { run, sent } = twitch(() => ok({ data: [] }), {
    scopes: ["user:read:follows"],
  });
  const result = await run(call(checkSubscription, { channel_id: "11" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(sent.length, 0);
});

test("without the follows scope, who is live asks for a new sign-in and sends nothing", async () => {
  const { run, sent } = twitch(() => ok({ data: [] }), {
    scopes: ["user:read:subscriptions"],
  });
  const result = await run(call(followedStreams, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(sent.length, 0);
});

test("a call naming no account sends as the account connect resolved, whose id it carries", async () => {
  const { run, sent } = twitch(() => ok({ data: [] }));
  const result = await run(call(followedStreams, {}));
  assert.ok(result._tag === "Success");
  // The id in user_id must belong to the token: both come from the same resolved account.
  assert.deepEqual(
    sent.map(({ account, query }) => [account, query?.user_id]),
    [["work", VIEWER]]
  );
});

test("the description asks connect for Twitch's Client-Id header on every request, and connect takes it", async () => {
  // withConnect refuses a description connect would not register.
  assert.equal(twitchService.api.client_id_header, "Client-Id");
  const { run } = twitch(() => ok({ data: [] }));
  const result = await run(call(followedStreams, {}));
  assert.ok(result._tag === "Success");
});

test("a channel's schedule comes soonest first with what is called off, and none for a channel that keeps none", async () => {
  const { run, sent } = twitch((request) =>
    request.query?.broadcaster_id === "11"
      ? ok({
          data: {
            broadcaster_id: "11",
            broadcaster_login: "alpha",
            broadcaster_name: "Alpha",
            segments: [
              {
                canceled_until: null,
                category: { id: "509658", name: "Just Chatting" },
                end_time: "2026-12-14T20:00:00Z",
                id: "s1",
                is_recurring: true,
                start_time: "2026-12-14T18:00:00Z",
                title: "Weekly chat",
              },
              {
                canceled_until: "2026-12-16T20:00:00Z",
                category: null,
                end_time: null,
                id: "s2",
                is_recurring: false,
                start_time: "2026-12-16T18:00:00Z",
                title: "",
              },
            ],
            vacation: null,
          },
          pagination: { cursor: "next" },
        })
      : refused(404, "Not Found")
  );
  const kept = await run(call(getSchedule, { channel_id: "11", limit: 2 }));
  const none = await run(call(getSchedule, { channel_id: "22" }));
  assert.ok(kept._tag === "Success" && none._tag === "Success");
  assert.deepEqual(kept.success, {
    next_cursor: "next",
    streams: [
      {
        canceled: false,
        category: "Just Chatting",
        ends_at: "2026-12-14T20:00:00Z",
        id: "s1",
        recurring: true,
        starts_at: "2026-12-14T18:00:00Z",
        title: "Weekly chat",
      },
      {
        canceled: true,
        category: null,
        ends_at: null,
        id: "s2",
        recurring: false,
        starts_at: "2026-12-16T18:00:00Z",
        title: "",
      },
    ],
    vacation: null,
  });
  assert.deepEqual(none.success, {
    next_cursor: null,
    streams: [],
    vacation: null,
  });
  assert.deepEqual(sent[0]?.query, { broadcaster_id: "11", first: "2" });
  assert.equal(sent[0]?.path, "/helix/schedule");
});

test("the top categories come most watched first, with box art that loads", async () => {
  const { run, sent } = twitch(() =>
    ok({
      data: [
        {
          box_art_url:
            "https://static-cdn.jtvnw.net/ttv-boxart/509658-{width}x{height}.jpg",
          id: "509658",
          igdb_id: "",
          name: "Just Chatting",
        },
      ],
      pagination: { cursor: "more" },
    })
  );
  const result = await run(call(topCategories, { limit: 1 }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    categories: [
      {
        box_art: "https://static-cdn.jtvnw.net/ttv-boxart/509658-285x380.jpg",
        id: "509658",
        name: "Just Chatting",
      },
    ],
    next_cursor: "more",
  });
  assert.equal(sent[0]?.path, "/helix/games/top");
});
