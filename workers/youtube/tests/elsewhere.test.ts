// What this worker does not reach refuses, naming the route that does, and sends nothing. What
// speaks to other people or spends money (a comment, a membership, a Super Chat) is served under
// the guard: a hold alone never runs it, and a standing "always allow" rule or a permissive mode
// only lets it reach its refusal, NotOffered, before any approval is asked for or used. What each
// would ask a person to approve is built from its exact arguments.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call, CallFailed } from "iii-effect";
import { NotOffered } from "watching/backend";

import { requestFor } from "../src/approval.ts";
import {
  clearHistory,
  deleteVideo,
  dontRecommend,
  homeFeed,
  joinMembership,
  listComments,
  listMemberships,
  listNotifications,
  notInterested,
  pauseHistory,
  postComment,
  savePlaylist,
  setBell,
  superChat,
  updateVideo,
  uploadVideo,
} from "../src/contracts.ts";
import { failure, ok, standIn } from "./fixtures.ts";
import type { Rules } from "./fixtures.ts";

/** Which route a refusal names: the web sessions, a scope, the publishing calls, or itself. */
const routeOf = (route: string) => {
  if (route.includes("youtube.force-ssl")) {
    return "scope";
  }
  if (route.includes("videos.insert")) {
    return "publishing";
  }
  return route.startsWith("the signed-in web sessions") ? "web" : route;
};

await test("each capability no route of this worker reaches refuses with NotOffered and its route", async () => {
  const { run, sent } = standIn(ok({}));
  const refusals = [
    failure(await run(call(listMemberships, {}))),
    failure(await run(call(setBell, { bell: "all", channel_id: "UCa" }))),
    failure(await run(call(homeFeed, {}))),
    failure(await run(call(notInterested, { id: "v1" }))),
    failure(await run(call(dontRecommend, { channel_id: "UCa" }))),
    failure(await run(call(listNotifications, {}))),
    failure(await run(call(pauseHistory, { paused: true }))),
    failure(await run(call(clearHistory, {}))),
    failure(await run(call(savePlaylist, { id: "PLother" }))),
    failure(await run(call(listComments, { video_id: "v1" }))),
    failure(
      await run(
        call(uploadVideo, {
          file: { bucket: "media", key: "a.mp4" },
          title: "Mine",
        })
      )
    ),
    failure(await run(call(updateVideo, { id: "v1", title: "Mine" }))),
    failure(await run(call(deleteVideo, { id: "v1" }))),
  ];
  const routes = refusals.map((refused) => {
    assert.ok(refused instanceof NotOffered);
    return routeOf(refused.route);
  });
  assert.deepEqual(routes, [
    "web",
    "web",
    "web",
    "web",
    "web",
    "web",
    "web",
    "web",
    "web",
    "scope",
    "publishing",
    "publishing",
    "publishing",
  ]);
  assert.deepEqual(sent, []);
});

/** The three held calls, each with input that would spend or send. */
const HELD = [
  {
    call: call(postComment, { text: "Great video", video_id: "v1" }),
    name: "posting a comment",
    route: "scope",
  },
  {
    call: call(joinMembership, { channel_id: "UCa", tier: "Member" }),
    name: "joining a membership",
    route: "web",
  },
  {
    call: call(superChat, {
      amount: 5,
      currency: "USD",
      text: "Thanks",
      video_id: "v1",
    }),
    name: "a Super Chat",
    route: "web",
  },
] as const;

const WHEN: readonly { name: string; rules: Rules }[] = [
  { name: "a hold alone", rules: { answer: "hold" } },
  {
    name: "a standing always-allow rule",
    rules: {
      answer: "continue",
      reason: "always allow this function",
      rule: "always-allow",
    },
  },
  {
    name: "a permissive mode",
    rules: {
      answer: "continue",
      reason: "the session's mode lets every call through without asking",
      rule: "mode:allow-all",
    },
  },
];

for (const held of HELD) {
  for (const when of WHEN) {
    // oxlint-disable-next-line no-await-in-loop -- one test after another, as node:test runs them
    await test(`${held.name} under ${when.name} sends nothing`, async () => {
      const { run, sent } = standIn(ok({}), {}, { rules: when.rules });
      const refused = failure(await run(held.call));
      if (when.rules.answer === "hold") {
        // The guard refuses it before the handler runs.
        assert.ok(refused instanceof CallFailed);
        assert.equal(refused.code, "held");
      } else {
        // Let through by the rules, it refuses first: no approval is asked for or used.
        assert.ok(refused instanceof NotOffered);
        assert.equal(routeOf(refused.route), held.route);
      }
      assert.deepEqual(sent, []);
    });
  }
}

await test("each held call asks a person to approve exactly its arguments, in words", () => {
  assert.deepEqual(
    requestFor.comment({
      account: "personal",
      text: "Great video",
      video_id: "v1",
    }),
    {
      arguments: { account: "personal", text: "Great video", video_id: "v1" },
      function: postComment.id,
      words: 'Post the comment "Great video" on video v1, for everyone to read',
    }
  );
  assert.deepEqual(
    requestFor.membership({ channel_id: "UCa", tier: "Member" }),
    {
      arguments: { channel_id: "UCa", tier: "Member" },
      function: joinMembership.id,
      words:
        "Join the membership of channel UCa at the tier Member, paid by the person",
    }
  );
  assert.deepEqual(
    requestFor.superChat({
      amount: 5,
      currency: "USD",
      text: "Thanks",
      video_id: "v1",
    }),
    {
      arguments: { amount: 5, currency: "USD", text: "Thanks", video_id: "v1" },
      function: superChat.id,
      words: 'Send a Super Chat of 5 USD in the chat of v1, saying "Thanks"',
    }
  );
});
