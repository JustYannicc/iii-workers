// Twitch behind the watching layer, against a stand-in connect: followed channels with live and
// paid, what came out since a moment, connect's failures as ServiceFailed, and the refusals.
import assert from "node:assert/strict";

import { SignInRequired } from "connect/contracts";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  NotOffered,
  NotPossible,
  ServiceFailed,
  watching,
} from "../src/contracts.ts";
import {
  followed,
  ok,
  refused,
  stream,
  twitch,
  video,
  VIEWER,
  alpha,
  beta,
} from "./fixtures.ts";

test("subscriptions are the followed channels, with who is live and who is paid for", async () => {
  const { run, sent } = twitch((request) => {
    switch (request.path) {
      case "/helix/channels/followed": {
        return ok({
          data: followed.slice(0, 2),
          pagination: { cursor: "more" },
          total: 3,
        });
      }
      case "/helix/streams/followed": {
        return ok({ data: [stream("s1", beta)], pagination: {} });
      }
      default: {
        return request.query?.broadcaster_id === "22"
          ? ok({ data: [{ is_gift: false, tier: "1000" }] })
          : refused(404, "no subscription");
      }
    }
  });
  const result = await run(
    call(watching.subscriptions, { account: "work", limit: 2 })
  );
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.query?.user_id, VIEWER);
  assert.deepEqual(result.success, {
    // The default account, named: connect resolved it.
    account: "work",
    next_cursor: "more",
    subscriptions: [
      {
        account: "work",
        id: "11",
        kind: "channel",
        live: false,
        name: "Alpha",
        paid: false,
        service: "twitch",
        since: "2026-12-01T10:00:00Z",
        url: "https://www.twitch.tv/alpha",
      },
      {
        account: "work",
        id: "22",
        kind: "channel",
        live: true,
        name: "Beta",
        paid: true,
        service: "twitch",
        since: "2026-11-01T10:00:00Z",
        tier: "Tier 1",
        url: "https://www.twitch.tv/beta",
      },
    ],
  });
});

const onlyAlpha = (request: { path: string }) =>
  request.path === "/helix/channels/followed"
    ? ok({ data: [alpha] })
    : ok({ data: [] });

test("without the subscriptions scope, or with the check off, nobody is asked about paying", async () => {
  const cases = [
    { scopes: ["user:read:follows"] },
    { settings: { check_paid_subscriptions: false } },
  ].map(async (options) => {
    const { run, sent } = twitch(onlyAlpha, options);
    const result = await run(call(watching.subscriptions, {}));
    assert.ok(result._tag === "Success");
    assert.equal(result.success.subscriptions[0]?.paid, undefined);
    assert.ok(sent.every(({ path }) => path !== "/helix/subscriptions/user"));
  });
  await Promise.all(cases);
});

// A broadcast live now, started half an hour ago, whatever the day the tests run.
const liveSince = new Date(Date.now() - 30 * 60_000);
const liveStarted = liveSince.toISOString();
const vodStarted = new Date(liveSince.getTime() + 1000).toISOString();

// Each channel's videos as Twitch keeps them, newest first; gamma's are not to be had.
const channelVideosOf = new Map<string, readonly ReturnType<typeof video>[]>([
  [
    "11",
    [
      // The broadcast still live already has its VOD; the stream stands for it.
      video("a-now", alpha, vodStarted, { stream_id: "live-a" }),
      // A broadcast Twitch did not list as live, still recording: its end is about now.
      video(
        "a-recording",
        alpha,
        new Date(Date.now() - 3_600_000).toISOString(),
        {
          stream_id: "unlisted",
        }
      ),
      // Started before since and ended after it (1h2m3s): it came out when it ended.
      video("a-ended", alpha, "2026-11-30T23:30:00Z"),
      video("a-old", alpha, "2026-11-01T00:00:00Z"),
    ],
  ],
  [
    "22",
    [
      video("b-hl", beta, "2026-12-10T13:00:00Z", { type: "highlight" }),
      video("b-new", beta, "2026-12-10T12:00:00Z", { type: "upload" }),
    ],
  ],
]);

test("releases are the live streams and the videos since then, newest first, one live broadcast once", async () => {
  const { run, sent } = twitch(
    (request) => {
      if (request.path === "/helix/streams/followed") {
        return ok({ data: [stream("live-a", alpha, liveStarted)] });
      }
      if (request.path === "/helix/channels/followed") {
        return ok({ data: followed });
      }
      const videos = channelVideosOf.get(request.query?.user_id ?? "");
      if (videos === undefined) {
        return refused(404, "Not Found");
      }
      const type = request.query?.type ?? "all";
      return ok({
        data: videos.filter((each) => type === "all" || each.type === type),
      });
    },
    { settings: { release_video_types: ["archive", "upload"] } }
  );
  const result = await run(
    call(watching.releases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.items.map(({ id }) => id),
    ["live-a", "b-new", "a-ended"]
  );
  // A past broadcast is dated by when it ended.
  assert.equal(
    result.success.items[2]?.published_at,
    "2026-12-01T00:32:03.000Z"
  );
  const [live, upload] = result.success.items;
  assert.equal(live?.kind, "stream");
  assert.equal(live?.live, true);
  assert.equal(upload?.kind, "video");
  assert.equal(upload?.duration_seconds, 3723);
  // Each channel was asked once per kind wanted; gamma's refusal left out gamma alone.
  assert.deepEqual(
    sent
      .filter(({ path }) => path === "/helix/videos")
      .map(({ query }) => `${query?.user_id}:${query?.type}`)
      .toSorted(),
    [
      "11:archive",
      "11:upload",
      "22:archive",
      "22:upload",
      "33:archive",
      "33:upload",
    ]
  );
});

test("releases look through release_most_channels followed channels at a time, and the cursor goes on with the next", async () => {
  const { run, sent } = twitch(
    (request) => {
      if (request.path === "/helix/channels/followed") {
        return request.query?.after === "more"
          ? ok({ data: [beta] })
          : ok({ data: [alpha], pagination: { cursor: "more" } });
      }
      return request.path === "/helix/videos" && request.query?.user_id === "22"
        ? ok({
            data: [
              video("b1", beta, "2026-12-03T10:00:00Z", { type: "upload" }),
            ],
          })
        : ok({ data: [] });
    },
    { settings: { release_most_channels: 1 } }
  );
  const since = "2026-12-01T00:00:00Z";
  const first = await run(call(watching.releases, { since }));
  assert.ok(first._tag === "Success");
  assert.deepEqual(first.success.items, []);
  assert.deepEqual(
    sent.find(({ path }) => path === "/helix/channels/followed")?.query,
    { first: "1", user_id: VIEWER }
  );
  // One channel: its videos, and its past broadcasts on their own.
  assert.equal(sent.filter(({ path }) => path === "/helix/videos").length, 2);
  // More channels follow: the answer says so with a cursor, which the layer reports as cut_short.
  const cursor = first.success.next_cursor ?? "";
  assert.notEqual(cursor, "");
  const before = sent.length;
  const second = await run(call(watching.releases, { cursor, since }));
  assert.ok(second._tag === "Success");
  assert.deepEqual(
    second.success.items.map(({ id }) => id),
    ["b1"]
  );
  assert.equal(second.success.next_cursor, null);
  // Who is live, and the next channel only; its streams were given with the first.
  assert.deepEqual(
    sent
      .slice(before)
      .map(({ path, query }) => [path, query?.after ?? query?.user_id]),
    [
      ["/helix/streams/followed", VIEWER],
      ["/helix/channels/followed", "more"],
      ["/helix/videos", "22"],
      ["/helix/videos", "22"],
    ]
  );
});

test("a cursor this worker did not give, or one for another since, is refused, not started over", async () => {
  const { run, sent } = twitch(() => ok({ data: [] }));
  const since = "2026-12-01T00:00:00Z";
  const first = await run(call(watching.releases, { since }));
  assert.ok(first._tag === "Success");
  const strange = await run(call(watching.releases, { cursor: "2", since }));
  const other = await run(
    call(watching.releases, {
      cursor: Buffer.from(
        JSON.stringify({ account: "work", after: null, page: null, since })
      ).toString("base64url"),
      since: "2026-12-02T00:00:00Z",
    })
  );
  for (const result of [strange, other]) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof ServiceFailed
    );
    assert.equal(result.failure.code, "bad_cursor");
  }
  // The first call's walk only: who is live, and the followed channels (none).
  assert.equal(sent.length, 2);
});

/** Twitch with two followed channels, the second of them answered with `answer`. */
const secondChannel =
  (answer: ReturnType<typeof ok>) =>
  (request: { path: string; query?: Readonly<Record<string, string>> }) => {
    if (request.path === "/helix/channels/followed") {
      return ok({ data: [alpha, beta] });
    }
    if (request.path === "/helix/streams/followed") {
      return ok({ data: [] });
    }
    if (request.query?.user_id === "22") {
      return answer;
    }
    return ok({
      data: [video("a1", alpha, "2026-12-03T10:00:00Z", { type: "upload" })],
    });
  };

const SINCE = "2026-12-01T00:00:00Z";

test.each([403, 404])(
  "a channel Twitch answers with %i is left out, and counted",
  async (status) => {
    const { run } = twitch(secondChannel(refused(status, "gone")));
    const left = await run(call(watching.releases, { since: SINCE }));
    assert.ok(left._tag === "Success");
    assert.deepEqual(
      left.success.items.map(({ id }) => id),
      ["a1"]
    );
    // The answer says one channel was left out.
    assert.equal(left.success.skipped, 1);
  }
);

test.each([
  ["another refusal", refused(400, "no"), "refused"],
  ["a redirect", refused(302, ""), "refused"],
  ["a limit", refused(429, "Too Many Requests"), "unavailable"],
  ["an outage", refused(503, "down"), "unavailable"],
  ["an answer that cannot be read", ok({ data: "not a list" }), "unexpected"],
])(
  "%s about one channel fails the walk, which the caller sees",
  async (_what, answer, code) => {
    const { run } = twitch(secondChannel(answer));
    const failed = await run(call(watching.releases, { since: SINCE }));
    assert.ok(
      failed._tag === "Failure" && failed.failure instanceof ServiceFailed
    );
    assert.equal(failed.failure.code, code);
  }
);

test("connect's failures reach the layer as ServiceFailed, with the link a person opens", async () => {
  const signIn = new SignInRequired({
    account: "work",
    reason: "Twitch ended the sign-in.",
    service: "twitch",
    sign_in_url: "https://engine.example.com/connect/start?service=twitch",
  });
  const { run } = twitch(() => signIn);
  const result = await run(
    call(watching.releases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(result.failure.code, "sign_in_required");
  assert.equal(
    result.failure.sign_in_url,
    "https://engine.example.com/connect/start?service=twitch"
  );

  const codes = await Promise.all(
    [403, 404, 429, 500].map(async (status) => {
      const { run: again } = twitch(() => refused(status, "no"));
      const failed = await again(call(watching.subscriptions, {}));
      assert.ok(
        failed._tag === "Failure" && failed.failure instanceof ServiceFailed
      );
      return failed.failure.code;
    })
  );
  // The layer's own mapping: a refusal is refused, a 404 not_found, a busy Twitch unavailable.
  assert.deepEqual(codes, [
    "refused",
    "not_found",
    "unavailable",
    "unavailable",
  ]);
});

test("what Twitch has no place for is NotPossible, what needs the web session NotOffered, and nothing is sent", async () => {
  const { run, sent } = twitch(() => ok({}));
  const lists = await run(call(watching.lists, {}));
  assert.ok(lists._tag === "Success");
  assert.deepEqual(lists.success, {
    account: "work",
    lists: [],
    next_cursor: null,
  });
  const refusals = [
    [await run(call(watching.listItems, { list: "any" })), "none"],
    [
      await run(call(watching.addToList, { item_id: "1", list: "any" })),
      "none",
    ],
    [
      await run(call(watching.removeFromList, { item_id: "1", list: "any" })),
      "none",
    ],
    [
      await run(call(watching.setWatched, { item_id: "1", watched: true })),
      "none",
    ],
    [await run(call(watching.progress, { item_ids: ["1"] })), "web"],
    [
      await run(
        call(watching.setProgress, { item_id: "1", position_seconds: 60 })
      ),
      "web",
    ],
    [await run(call(watching.history, {})), "web"],
  ] as const;
  for (const [result, route] of refusals) {
    assert.ok(result._tag === "Failure");
    if (route === "none") {
      assert.ok(result.failure instanceof NotPossible);
      assert.equal(result.failure.service, "twitch");
    } else {
      assert.ok(result.failure instanceof NotOffered);
      assert.match(result.failure.route, /signed-in web sessions route/u);
    }
  }
  assert.equal(sent.length, 0);
});

test("a paid check Twitch refuses for one channel leaves its paid out, not the list", async () => {
  const { run } = twitch((request) => {
    if (request.path === "/helix/channels/followed") {
      return ok({ data: [alpha, beta] });
    }
    if (request.path === "/helix/streams/followed") {
      return ok({ data: [] });
    }
    return request.query?.broadcaster_id === "11"
      ? refused(429, "Too Many Requests")
      : ok({ data: [{ is_gift: false, tier: "3000" }] });
  });
  const result = await run(call(watching.subscriptions, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.subscriptions.map(({ name, paid, tier }) => ({
      name,
      paid,
      tier,
    })),
    [
      { name: "Alpha", paid: undefined, tier: undefined },
      { name: "Beta", paid: true, tier: "Tier 3" },
    ]
  );
});

test("a VOD held back as maybe recording still comes to a caller asking since its last call", async () => {
  // It ended eleven minutes ago; the caller last asked six minutes ago, when it was held back.
  const ended = Date.now() - 11 * 60_000;
  const started = new Date(ended - 3_723_000).toISOString();
  const { run } = twitch((request) => {
    if (request.path === "/helix/channels/followed") {
      return ok({ data: [alpha] });
    }
    return request.path === "/helix/videos"
      ? ok({ data: [video("held", alpha, started)] })
      : ok({ data: [] });
  });
  const result = await run(
    call(watching.releases, {
      since: new Date(Date.now() - 6 * 60_000).toISOString(),
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.items.map(({ id }) => id),
    ["held"]
  );
});

test("Twitch's limit on one channel's videos fails releases, so a caller asks again with the same since", async () => {
  const { run } = twitch((request) => {
    if (request.path === "/helix/channels/followed") {
      return ok({ data: [alpha, beta] });
    }
    if (request.path === "/helix/streams/followed") {
      return ok({ data: [] });
    }
    return request.query?.user_id === "22"
      ? refused(429, "Too Many Requests")
      : ok({ data: [] });
  });
  const result = await run(
    call(watching.releases, { since: "2026-12-01T00:00:00Z" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceFailed
  );
  assert.equal(result.failure.code, "unavailable");
});

test("past Twitch's 2,000 followed channels, not live is unknown and left out", async () => {
  const { run } = twitch((request) => {
    if (request.path === "/helix/channels/followed") {
      return ok({ data: [alpha, beta], total: 2500 });
    }
    return request.path === "/helix/streams/followed"
      ? ok({ data: [stream("s1", beta)] })
      : refused(404, "no");
  });
  const result = await run(call(watching.subscriptions, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.subscriptions.map(({ live, name }) => ({ live, name })),
    [
      { live: undefined, name: "Alpha" },
      { live: true, name: "Beta" },
    ]
  );
});

test("releases page by cursor through one newest-first list, and say whose they are", async () => {
  const many = Array.from({ length: 3 }, (_, index) =>
    video(`u${index}`, alpha, `2026-12-0${index + 2}T10:00:00Z`, {
      type: "upload",
    })
  );
  const answer = (request: { path: string }) => {
    if (request.path === "/helix/channels/followed") {
      return ok({ data: [alpha] });
    }
    return request.path === "/helix/videos"
      ? ok({ data: many })
      : ok({ data: [] });
  };
  const { run } = twitch(answer);
  const since = "2026-12-01T00:00:00Z";
  const first = await run(call(watching.releases, { limit: 2, since }));
  assert.ok(first._tag === "Success");
  assert.deepEqual(
    first.success.items.map(({ id }) => id),
    ["u2", "u1"]
  );
  assert.equal(first.success.account, "work");
  assert.ok(first.success.items.every((item) => item.account === "work"));
  const cursor = first.success.next_cursor ?? "";
  assert.notEqual(cursor, "");
  const second = await run(
    call(watching.releases, { cursor, limit: 2, since })
  );
  assert.ok(second._tag === "Success");
  assert.deepEqual(
    second.success.items.map(({ id }) => id),
    ["u0"]
  );
  assert.equal(second.success.next_cursor, null);
});

test("a page goes on after the last item given, even when the walk is read again in between", async () => {
  const uploads = [0, 1, 2].map((index) =>
    video(`u${index}`, alpha, `2026-12-0${index + 2}T10:00:00Z`, {
      type: "upload",
    })
  );
  const twitchNow = { live: true };
  const { run } = twitch((request) => {
    if (request.path === "/helix/channels/followed") {
      return ok({ data: [alpha] });
    }
    if (request.path === "/helix/streams/followed") {
      return ok({ data: twitchNow.live ? [stream("s1", alpha)] : [] });
    }
    return ok({ data: uploads });
  });
  const since = "2026-12-01T00:00:00Z";
  const first = await run(call(watching.releases, { limit: 2, since }));
  assert.ok(first._tag === "Success");
  assert.deepEqual(
    first.success.items.map(({ id }) => id),
    ["s1", "u2"]
  );
  // The stream ended; with nothing kept (release_cache_seconds 0) the next page reads anew.
  twitchNow.live = false;
  const second = await run(
    call(watching.releases, {
      cursor: first.success.next_cursor ?? "",
      limit: 2,
      since,
    })
  );
  assert.ok(second._tag === "Success");
  assert.deepEqual(
    second.success.items.map(({ id }) => id),
    ["u1", "u0"]
  );
  assert.equal(second.success.next_cursor, null);
});

test("a cursor given for one account is refused for another", async () => {
  const { run, sent } = twitch(() => ok({ data: [] }));
  const since = "2026-12-01T00:00:00Z";
  const cursor = Buffer.from(
    JSON.stringify({ account: "work", after: null, page: "more", since })
  ).toString("base64url");
  const other = await run(
    call(watching.releases, { account: "home", cursor, since })
  );
  assert.ok(other._tag === "Failure" && other.failure instanceof ServiceFailed);
  assert.equal(other.failure.code, "bad_cursor");
  assert.equal(sent.length, 0);
});
