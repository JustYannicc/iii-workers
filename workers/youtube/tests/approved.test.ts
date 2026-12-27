// Rating a video and subscribing run only on the person's approval of exactly that call: under a
// hold, a standing allow rule, a permissive mode or no receipt-issuing gate they refuse and send
// nothing; the person's allow of exactly that call lets them run once, after a check that the id
// still names what the person read; and the person deciding reads which video or channel by name.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { call } from "iii-effect";
import type { GateStandIn } from "person-approval/testing";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  deletePlaylist,
  describeDeletePlaylist,
  describeRate,
  describeSubscribe,
  NeedsPersonApproval,
  NotThatPlaylist,
  NotWhatWasApproved,
  rate,
  subscribe,
} from "../src/contracts.ts";
import { noContent, ok, page, standIn, subscription } from "./fixtures.ts";

const fromSession = { metadata: { __harness_session: "s_1" } };
const rating = { id: "v1", rating: "like" as const, title: "Mine" };
const subscribing = { channel_id: "UCa", name: "A channel" };

/** YouTube's answers: what the video and the channel are called, and the changes taken. */
const youtube =
  (titles: { video: string; channel: string }) => (request: Sent) => {
    if (request.method !== "GET") {
      return request.path.endsWith("/subscriptions")
        ? ok(subscription("UCa"))
        : noContent;
    }
    return request.path.endsWith("/videos")
      ? ok(page([{ id: "v1", snippet: { title: titles.video } }]))
      : ok(page([{ id: "UCa", snippet: { title: titles.channel } }]));
  };
const named = youtube({ channel: "A channel", video: "Mine" });

// What approval-gate does with an agent's call, and the person allowing exactly that call.
const WHEN = [
  { mode: "hold", name: "a hold alone" },
  { mode: "allow_rule", name: "a standing allow rule" },
  { mode: "full", name: "a permissive mode" },
  { mode: undefined, name: "no approval-gate at all" },
  { mode: "person_allows", name: "the person's allow of exactly that call" },
] as const;

/** How a call ended: it ran, or the approval's reason, or the failure. */
const endedAs = (result: { _tag: string; failure?: unknown }) => {
  if (result._tag === "Success") {
    return "ran";
  }
  return result.failure instanceof NeedsPersonApproval
    ? result.failure.reason
    : String(result.failure);
};

/** Each case of `WHEN` for one call: how it ended, and what it sent. */
const underEach = async (held: {
  readonly id: string;
  readonly input: unknown;
  readonly allow: (gate: GateStandIn) => void;
  readonly call: ReturnType<typeof call>;
}) =>
  await Promise.all(
    WHEN.map(async (when) => {
      const { approvals, run, sent } = standIn(
        named,
        {},
        { gate: when.mode !== undefined }
      );
      if (when.mode === "person_allows") {
        held.allow(approvals);
      } else if (when.mode !== undefined) {
        approvals.decide(when.mode, "s_1", held.id, held.input);
      }
      const result = await run(held.call);
      return {
        ended: endedAs(result),
        sent: sent.map(({ method, path }) => `${method} ${path}`),
        when: when.name,
      };
    })
  );

test("rating a video runs only on the person's allow of exactly that rating, after checking the video's title", async () => {
  const outcomes = await underEach({
    allow: (gate) => {
      gate.allow(rate, rating, "s_1");
    },
    call: call(rate, rating, fromSession),
    id: rate.id,
    input: rating,
  });
  const refused = { ended: "not_allowed", sent: [] };
  assert.deepEqual(
    outcomes.map(({ ended, sent }) => ({ ended, sent })),
    [
      refused,
      refused,
      refused,
      { ended: "no_gate", sent: [] },
      {
        ended: "ran",
        sent: ["GET /youtube/v3/videos", "POST /youtube/v3/videos/rate"],
      },
    ]
  );
});

test("subscribing runs only on the person's allow of exactly that subscription, after checking the channel's name", async () => {
  const outcomes = await underEach({
    allow: (gate) => {
      gate.allow(subscribe, subscribing, "s_1");
    },
    call: call(subscribe, subscribing, fromSession),
    id: subscribe.id,
    input: subscribing,
  });
  const refused = { ended: "not_allowed", sent: [] };
  assert.deepEqual(
    outcomes.map(({ ended, sent }) => ({ ended, sent })),
    [
      refused,
      refused,
      refused,
      { ended: "no_gate", sent: [] },
      {
        ended: "ran",
        sent: ["GET /youtube/v3/channels", "POST /youtube/v3/subscriptions"],
      },
    ]
  );
});

test("a subscription YouTube made is answered, though its time is none", async () => {
  const made = subscription("UCa");
  const { approvals, run } = standIn((request) =>
    request.method === "GET"
      ? named(request)
      : ok({ ...made, snippet: { ...made.snippet, publishedAt: "yesterday" } })
  );
  approvals.allow(subscribe, subscribing, "s_1");
  const result = await run(call(subscribe, subscribing, fromSession));
  assert.ok(result._tag === "Success", String(result));
  assert.equal(result.success.id, "UCa");
  assert.equal("since" in result.success, false);
});

test("an allow is for exactly one call: another rating is refused, and the allow is used once", async () => {
  const { approvals, run, sent } = standIn(named);
  approvals.allow(rate, rating, "s_1");
  const other = await run(
    call(rate, { ...rating, rating: "dislike" }, fromSession)
  );
  const first = await run(call(rate, rating, fromSession));
  const again = await run(call(rate, rating, fromSession));
  assert.ok(
    other._tag === "Failure" &&
      other.failure instanceof NeedsPersonApproval &&
      other.failure.reason === "arguments_changed"
  );
  assert.equal(first._tag, "Success");
  assert.ok(
    again._tag === "Failure" &&
      again.failure instanceof NeedsPersonApproval &&
      again.failure.reason === "allow_used"
  );
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "POST"]
  );
});

test("an approved id that names another video or channel than the person read changes nothing", async () => {
  const { approvals, run, sent } = standIn(
    youtube({ channel: "Someone else", video: "Not mine" })
  );
  approvals.allow(rate, rating, "s_1");
  approvals.allow(subscribe, subscribing, "s_1");
  const rated = await run(call(rate, rating, fromSession));
  const subscribed = await run(call(subscribe, subscribing, fromSession));
  assert.ok(
    rated._tag === "Failure" &&
      rated.failure instanceof NotWhatWasApproved &&
      rated.failure.found === "Not mine"
  );
  assert.ok(
    subscribed._tag === "Failure" &&
      subscribed.failure instanceof NotWhatWasApproved &&
      subscribed.failure.found === "Someone else"
  );
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "GET"]
  );
});

test("the person deciding reads which video or channel, by name, from which account", async () => {
  const { run } = standIn(ok({}));
  const lines = await Promise.all([
    run(call(describeRate, { arguments: { ...rating, account: "personal" } })),
    run(call(describeSubscribe, { arguments: subscribing })),
  ]);
  assert.deepEqual(
    lines.map((line) =>
      line._tag === "Success" ? line.success.summary : line
    ),
    [
      'Like the YouTube video "Mine", as others are shown. As account "personal" (v1)',
      'Subscribe to the YouTube channel "A channel". Its owner sees a new subscriber. As default account (UCa)',
    ]
  );
});

test("a title or a name cannot pass for the line's own words, and one with no room is refused", async () => {
  const { run } = standIn(ok({}));
  const title = 'Mine" (v9). As account "work\u202E';
  const rated = await run(
    call(describeRate, { arguments: { ...rating, title } })
  );
  assert.ok(rated._tag === "Success");
  assert.equal(
    rated.success.summary,
    String.raw`Like the YouTube video "Mine\" (v9). As account \"work\u202e", as others are shown. As default account (v1)`
  );
  const noRoom = "a".repeat(250);
  const long = await Promise.all([
    run(call(describeRate, { arguments: { ...rating, title: noRoom } })),
    run(
      call(describeSubscribe, { arguments: { ...subscribing, name: noRoom } })
    ),
  ]);
  for (const line of long) {
    assert.ok(line._tag === "Success");
    assert.match(line.success.summary, /^This will be refused: /u);
  }
});

test("every field a rating and a subscription take changes its line, beside YouTube's longest names", async () => {
  const { run } = standIn(ok({}));
  const longest = "a".repeat(100);
  assert.deepEqual(
    [
      ...(await unshownFields({
        contract: rate,
        crowd: { account: "a".repeat(32), title: longest },
        held: { id: "the title, which has to be that video's" },
        lineOf: async (input) => {
          const line = await run(call(describeRate, { arguments: input }));
          assert.ok(line._tag === "Success", JSON.stringify(line));
          return line.success.summary;
        },
        plain: rating,
        samples: [
          { account: "work" },
          { rating: "dislike" },
          { rating: "none" },
          { title: "Yours" },
        ],
      })),
      ...(await unshownFields({
        contract: subscribe,
        crowd: { account: "a".repeat(32), name: longest },
        held: { channel_id: "the name, which has to be that channel's" },
        lineOf: async (input) => {
          const line = await run(call(describeSubscribe, { arguments: input }));
          assert.ok(line._tag === "Success", JSON.stringify(line));
          return line.success.summary;
        },
        plain: subscribing,
        samples: [{ account: "work" }, { name: "B channel" }],
      })),
    ],
    []
  );
});

const deleting = {
  id: "PL1",
  name_now: "Road trip",
  privacy_now: "public",
} as const;

/** YouTube with one playlist, called and open to whom this says. */
const withPlaylist =
  (title: string, privacyStatus: string) => (request: Sent) =>
    request.method === "GET"
      ? ok(page([{ id: "PL1", snippet: { title }, status: { privacyStatus } }]))
      : noContent;

test("a playlist is deleted only on the person's allow, once its name and who sees it are what they read", async () => {
  const unasked = standIn(withPlaylist("Road trip", "public"));
  unasked.approvals.decide("hold", "s_1", deletePlaylist.id, deleting);
  const held = await unasked.run(call(deletePlaylist, deleting, fromSession));
  assert.equal(endedAs(held), "not_allowed");
  assert.deepEqual(unasked.sent, []);

  const others = [
    ["Another", "public"],
    ["Road trip", "private"],
  ] as const;
  const ended = await Promise.all(
    others.map(async ([title, privacy]) => {
      const worker = standIn(withPlaylist(title, privacy));
      worker.approvals.allow(deletePlaylist, deleting, "s_1");
      const result = await worker.run(
        call(deletePlaylist, deleting, fromSession)
      );
      return { result, sent: worker.sent };
    })
  );
  for (const { result, sent } of ended) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotThatPlaylist
    );
    assert.doesNotMatch(JSON.stringify(result.failure), /Road trip|Another/u);
    assert.ok(sent.every(({ method }) => method === "GET"));
  }

  const { approvals, run, sent } = standIn(withPlaylist("Road trip", "public"));
  approvals.allow(deletePlaylist, deleting, "s_1");
  assert.equal(
    endedAs(await run(call(deletePlaylist, deleting, fromSession))),
    "ran"
  );
  assert.deepEqual(
    sent.map(({ method, query }) => `${method} ${query?.id}`),
    ["GET PL1", "DELETE PL1"]
  );
});

test("the person deciding on a deletion reads who else loses the playlist", async () => {
  const { run } = standIn(ok({}));
  const lineOf = async (privacy_now: "private" | "public") => {
    const line = await run(
      call(describeDeletePlaylist, { arguments: { ...deleting, privacy_now } })
    );
    return line._tag === "Success" ? line.success.summary : line;
  };
  assert.equal(
    await lineOf("public"),
    'Delete your YouTube playlist "Road trip" for good. Everyone can see it, and whoever saved it loses it. The videos stay. As default account (PL1)'
  );
  assert.equal(
    await lineOf("private"),
    'Delete your YouTube playlist "Road trip" for good. Only you can see it. The videos stay. As default account (PL1)'
  );
});

test("every field a playlist's deletion takes changes its line", async () => {
  const { run } = standIn(ok({}));
  assert.deepEqual(
    await unshownFields({
      contract: deletePlaylist,
      crowd: { name_now: "Road trip ".repeat(40) },
      held: {
        id: "name_now, which has to be that playlist's; the line has the id when there is room",
      },
      lineOf: async (input) => {
        const line = await run(
          call(describeDeletePlaylist, { arguments: input })
        );
        assert.ok(line._tag === "Success", JSON.stringify(line));
        return line.success.summary;
      },
      plain: { ...deleting, privacy_now: "public" },
      samples: [
        { account: "work" },
        { name_now: "City trip" },
        { privacy_now: "private" },
        { privacy_now: "unlisted" },
      ],
    }),
    []
  );
});
