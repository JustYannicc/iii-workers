// Chat, clips and what still needs another route, against a stand-in connect: what is sent,
// what comes back, and that a sign-in without the scope is never sent to Twitch.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  buySubscription,
  cheer,
  createClip,
  getChannelPoints,
  getPrediction,
  listClips,
  listWhispers,
  NeedsPersonApproval,
  NotOffered,
  predict,
  readChat,
  redeemReward,
  sendChat,
  sendWhisper,
  setFollowing,
  SignInRequired,
  votePoll,
} from "../src/contracts.ts";
import { fromSession, gate, ok, twitch, VIEWER } from "./fixtures.ts";

/** Twitch's answer for channel 11's login, which a write checks against its id. */
const userAlpha = ok({
  data: [{ display_name: "Alpha", id: "11", login: "alpha" }],
});

await test("a chat message goes as the person to the channel, and a dropped one says why", async () => {
  gate.clear();
  const { run, sent } = twitch((request) =>
    request.path === "/helix/users"
      ? userAlpha
      : ok({
          data: [
            {
              drop_reason: { code: "slow_mode", message: "Slow mode is on." },
              is_sent: false,
              message_id: "",
            },
          ],
        })
  );
  const message = {
    channel_id: "11",
    channel_login: "alpha",
    message: "hello",
    reply_to: "m1",
  };
  gate.allow(sendChat, message, "s_1");
  const result = await run(call(sendChat, message, fromSession));
  // Its login checked against its id first, then the message.
  assert.deepEqual(sent[0]?.query, { id: "11" });
  assert.deepEqual(sent[1]?.body, {
    broadcaster_id: "11",
    message: "hello",
    reply_parent_message_id: "m1",
    sender_id: VIEWER,
  });
  assert.equal(sent[1]?.method, "POST");
  assert.equal(sent[1]?.path, "/helix/chat/messages");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    dropped: { code: "slow_mode", message: "Slow mode is on." },
    message_id: "",
    sent: false,
  });
});

await test("a sign-in without a write's scope asks the person to sign in again, and sends nothing", async () => {
  gate.clear();
  const { run, sent } = twitch(() => ok({ data: [] }), {
    scopes: ["user:read:follows"],
  });
  const hi = { channel_id: "11", channel_login: "alpha", message: "hi" };
  const clipping = { channel_id: "11", channel_login: "alpha" };
  gate.allow(sendChat, hi, "s_1");
  gate.allow(createClip, clipping, "s_1");
  const chat = await run(call(sendChat, hi, fromSession));
  const clip = await run(call(createClip, clipping, fromSession));
  for (const result of [chat, clip]) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof SignInRequired
    );
    assert.match(result.failure.reason, /did not grant/u);
  }
  assert.equal(sent.length, 0);
});

await test("a channel's clips come back in the worker's shape, a time window passed on", async () => {
  const { run, sent } = twitch(() =>
    ok({
      data: [
        {
          broadcaster_id: "11",
          broadcaster_name: "Alpha",
          created_at: "2026-12-10T10:00:00Z",
          creator_id: "99",
          creator_name: "Someone",
          duration: 29.9,
          embed_url: "https://clips.twitch.tv/embed?clip=c1",
          game_id: "1",
          id: "c1",
          is_featured: true,
          language: "en",
          thumbnail_url: "https://example.com/c1.jpg",
          title: "A clip",
          url: "https://clips.twitch.tv/c1",
          video_id: "",
          view_count: 7,
          vod_offset: null,
        },
      ],
      pagination: { cursor: "more" },
    })
  );
  const result = await run(
    call(listClips, {
      channel_id: "11",
      limit: 1,
      since: "2026-12-01T00:00:00Z",
      until: "2026-12-08T00:00:00Z",
    })
  );
  assert.deepEqual(sent[0]?.query, {
    broadcaster_id: "11",
    ended_at: "2026-12-08T00:00:00Z",
    first: "1",
    started_at: "2026-12-01T00:00:00Z",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_cursor, "more");
  assert.deepEqual(result.success.clips[0], {
    channel: { id: "11", name: "Alpha" },
    created_at: "2026-12-10T10:00:00Z",
    creator: { id: "99", name: "Someone" },
    duration_seconds: 29.9,
    featured: true,
    id: "c1",
    thumbnail: "https://example.com/c1.jpg",
    title: "A clip",
    url: "https://clips.twitch.tv/c1",
    video_id: null,
    views: 7,
  });
});

await test("clipping a channel asks Twitch for it and hands back where to edit it", async () => {
  gate.clear();
  const { run, sent } = twitch((request) =>
    request.path === "/helix/users"
      ? userAlpha
      : {
          body: {
            data: [{ edit_url: "https://clips.twitch.tv/c2/edit", id: "c2" }],
          },
          status: 202,
        }
  );
  const clipping = {
    channel_id: "11",
    channel_login: "alpha",
    duration_seconds: 15,
    title: "Wow",
  };
  gate.allow(createClip, clipping, "s_1");
  const result = await run(call(createClip, clipping, fromSession));
  // The same allow makes no second clip.
  const again = await run(call(createClip, clipping, fromSession));
  assert.ok(
    again._tag === "Failure" &&
      again.failure instanceof NeedsPersonApproval &&
      again.failure.reason === "allow_used"
  );
  assert.equal(sent.filter(({ method }) => method === "POST").length, 1);
  assert.equal(sent[1]?.method, "POST");
  assert.deepEqual(sent[1]?.query, {
    broadcaster_id: "11",
    duration: "15",
    title: "Wow",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    edit_url: "https://clips.twitch.tv/c2/edit",
    id: "c2",
  });
});

await test("what needs another route refuses with NotOffered, naming it, and sends nothing", async () => {
  gate.clear();
  const { run, sent } = twitch(() => ok({}));
  // Those that send or spend refuse first, before anything is asked of the person.
  const whisper = { message: "hi", to_user_id: "22", to_user_login: "beta" };
  const sub = {
    channel_id: "11",
    channel_login: "alpha",
    tier: "1000" as const,
  };
  const reward = {
    channel_id: "11",
    channel_login: "alpha",
    cost: 500,
    reward_id: "r1",
  };
  const bits = { bits: 100, channel_id: "11", channel_login: "alpha" };
  const results = await Promise.all([
    run(
      call(setFollowing, {
        channel_id: "11",
        channel_login: "alpha",
        following: true,
      })
    ),
    run(call(readChat, { channel_id: "11" })),
    run(call(sendWhisper, whisper, fromSession)),
    run(call(listWhispers, {})),
    run(call(buySubscription, sub, fromSession)),
    run(call(getPrediction, { channel_id: "11" })),
    run(
      call(predict, {
        channel_id: "11",
        channel_login: "alpha",
        outcome_id: "o1",
        points: 10,
        prediction_id: "p1",
      })
    ),
    run(call(getChannelPoints, { channel_id: "11" })),
    run(call(redeemReward, reward, fromSession)),
    run(call(cheer, bits, fromSession)),
    run(
      call(
        votePoll,
        {
          channel_id: "11",
          channel_login: "alpha",
          choice_id: "c1",
          poll_id: "p1",
        },
        fromSession
      )
    ),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.equal(result.failure.service, "twitch");
    assert.notEqual(result.failure.route, "");
  }
  assert.equal(sent.length, 0);
});
