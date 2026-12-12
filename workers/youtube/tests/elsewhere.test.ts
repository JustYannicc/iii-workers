// What this worker does not reach refuses, naming the route that does, and sends nothing. What
// sends something in the person's name or spends their money (a comment, a report, a membership,
// a Super Chat, and the person's own videos) is marked for person-approval, and refuses first: under a hold, a standing allow
// rule, a permissive mode, no approval-gate, or the person's allow of exactly that call, it fails
// with NotOffered and its route, asks approval-gate nothing, spends no allow and sends nothing.
// Each says, in a line, what it would do.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import type { GateStandIn } from "person-approval/testing";
import { NotOffered } from "watching/backend";

import {
  clearHistory,
  deleteVideo,
  describeComment,
  describeDelete,
  describeMembership,
  describeReport,
  describeSuperChat,
  describeUpdate,
  describeUpload,
  dontRecommend,
  homeFeed,
  joinMembership,
  listComments,
  listMemberships,
  listNotifications,
  notInterested,
  pauseHistory,
  postComment,
  reportVideo,
  savePlaylist,
  setBell,
  superChat,
  updateVideo,
  uploadVideo,
} from "../src/contracts.ts";
import { failure, ok, standIn } from "./fixtures.ts";

/** Which route a refusal names: the web sessions, a scope, the publishing calls, or itself. */
const routeOf = (route: string) => {
  if (route.includes("youtube.force-ssl")) {
    return "scope";
  }
  if (route.includes("videos.insert")) {
    return "publishing";
  }
  if (route.includes("Report menu")) {
    return "report";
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

/** The calls that send or spend, each with input that would, as an agent's call carries it. */
const fromSession = { metadata: { __harness_session: "s_1" } };
const comment = { text: "Great video", video_id: "v1" };
const membership = {
  amount: 4.99,
  channel_id: "UCa",
  currency: "USD",
  tier: "Member",
};
const chat = { amount: 5, currency: "USD", text: "Thanks", video_id: "v1" };
const report = { id: "v1", reason_id: "S" };
const upload = {
  file: { bucket: "videos", key: "mine.mp4" },
  privacy: "public" as const,
  title: "Mine",
};
const change = { id: "v1", privacy: "public" as const, title: "Mine" };
const removal = { id: "v1" };
const HELD = [
  {
    allow: (gate: GateStandIn) => {
      gate.allow(postComment, comment, "s_1");
    },
    call: call(postComment, comment, fromSession),
    id: postComment.id,
    input: comment,
    name: "posting a comment",
    route: "scope",
  },
  {
    allow: (gate: GateStandIn) => {
      gate.allow(joinMembership, membership, "s_1");
    },
    call: call(joinMembership, membership, fromSession),
    id: joinMembership.id,
    input: membership,
    name: "joining a membership",
    route: "web",
  },
  {
    allow: (gate: GateStandIn) => {
      gate.allow(superChat, chat, "s_1");
    },
    call: call(superChat, chat, fromSession),
    id: superChat.id,
    input: chat,
    name: "a Super Chat",
    route: "web",
  },
  {
    allow: (gate: GateStandIn) => {
      gate.allow(reportVideo, report, "s_1");
    },
    call: call(reportVideo, report, fromSession),
    id: reportVideo.id,
    input: report,
    name: "reporting a video",
    route: "report",
  },
  {
    allow: (gate: GateStandIn) => {
      gate.allow(uploadVideo, upload, "s_1");
    },
    call: call(uploadVideo, upload, fromSession),
    id: uploadVideo.id,
    input: upload,
    name: "uploading a video",
    route: "publishing",
  },
  {
    allow: (gate: GateStandIn) => {
      gate.allow(updateVideo, change, "s_1");
    },
    call: call(updateVideo, change, fromSession),
    id: updateVideo.id,
    input: change,
    name: "changing one of the person's videos",
    route: "publishing",
  },
  {
    allow: (gate: GateStandIn) => {
      gate.allow(deleteVideo, removal, "s_1");
    },
    call: call(deleteVideo, removal, fromSession),
    id: deleteVideo.id,
    input: removal,
    name: "deleting one of the person's videos",
    route: "publishing",
  },
] as const;

// What approval-gate does with an agent's call, and the person allowing exactly that call.
const WHEN = [
  { mode: "hold", name: "a hold alone" },
  { mode: "allow_rule", name: "a standing allow rule" },
  { mode: "full", name: "a permissive mode" },
  { mode: undefined, name: "no approval-gate at all" },
  { mode: "person_allows", name: "the person's allow of exactly that call" },
] as const;

for (const held of HELD) {
  for (const when of WHEN) {
    // oxlint-disable-next-line no-await-in-loop -- one test after another, as node:test runs them
    await test(`${held.name} under ${when.name} refuses first: NotOffered, no allow spent, nothing sent`, async () => {
      const { approvals, run, sent } = standIn(
        ok({}),
        {},
        { gate: when.mode !== undefined }
      );
      if (when.mode === "person_allows") {
        held.allow(approvals);
      } else if (when.mode !== undefined) {
        approvals.decide(when.mode, "s_1", held.id, held.input);
      }
      const before = approvals.size;
      const refused = failure(await run(held.call));
      assert.ok(refused instanceof NotOffered);
      assert.equal(routeOf(refused.route), held.route);
      // approval-gate was asked nothing, and an allow the person gave is still there.
      assert.deepEqual(approvals.asked, []);
      assert.equal(approvals.size, before);
      assert.deepEqual(sent, []);
    });
  }
}

await test("the person deciding reads what each call would do, from which account, for how much", async () => {
  const { run } = standIn(ok({}));
  const lines = await Promise.all([
    run(
      call(describeComment, { arguments: { ...comment, account: "personal" } })
    ),
    run(call(describeMembership, { arguments: membership })),
    run(call(describeSuperChat, { arguments: chat })),
    run(
      call(describeReport, {
        arguments: { ...report, secondary_reason_id: "33" },
      })
    ),
    run(call(describeUpload, { arguments: upload })),
    run(call(describeUpdate, { arguments: change })),
    run(call(describeDelete, { arguments: removal })),
  ]);
  assert.deepEqual(
    lines.map((line) =>
      line._tag === "Success" ? line.success.summary : line
    ),
    [
      "Post a comment on YouTube video v1 from account personal, for everyone to read: Great video",
      "Join the Member membership of YouTube channel UCa from the default account, for 4.99 USD a month",
      "Send a Super Chat of 5 USD in the live chat of YouTube video v1 from the default account, saying: Thanks",
      "Report YouTube video v1 for reason S (33) from the default account",
      "Upload a video titled Mine to the YouTube channel of the default account, public",
      "Change YouTube video v1 of the default account, titled Mine, made public",
      "Delete YouTube video v1 from the channel of the default account",
    ]
  );
});
