// What sends something to someone else in the person's name and can run (a chat message, a clip)
// runs behind guard() and only on the person's approval of exactly that call (person-approval): a
// hold alone, a standing allow rule, a permissive mode and no guard at all each send nothing, and
// an exact allow sends once. What would send or spend but cannot run here refuses with NotOffered
// first, under each of them, and spends no allow.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Sent } from "connect/testing";
import { withConnect } from "connect/testing";
import { Effect, Layer } from "effect";
import { call, CallFailed, decide, guard, implement, serve } from "iii-effect";

import {
  buySubscription,
  cheer,
  createClip,
  describeBuySubscription,
  describeCreateClip,
  describePredict,
  describeRedeemReward,
  describeSendChat,
  describeSetFollowing,
  NeedsPersonApproval,
  NotOffered,
  predict,
  redeemReward,
  sendChat,
  sendWhisper,
  setFollowing,
  WrongChannel,
} from "../src/contracts.ts";
import { refusingLive, refusingWritesLive } from "../src/refusals.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { sendsLive, socialLive } from "../src/social.ts";
import { fromSession, gate, ok, SCOPES, SETTINGS, VIEWER } from "./fixtures.ts";

type Answer = typeof decide.output.Type;

/** Twitch: a chat message posted, a clip being made. */
const helix = (sent: Sent) => {
  if (sent.path === "/helix/users") {
    // Twitch knows no user 99.
    if (sent.query?.id === "99") {
      return ok({ data: [] });
    }
    const alpha = sent.query?.id === "11";
    return ok({
      data: [
        {
          display_name: alpha ? "Alpha" : "Beta",
          id: sent.query?.id ?? "",
          login: alpha ? "alpha" : "beta",
        },
      ],
    });
  }
  if (sent.path === "/helix/clips") {
    return {
      body: {
        data: [{ edit_url: "https://clips.twitch.tv/c1/edit", id: "c1" }],
      },
      status: 202,
    };
  }
  return ok({ data: [{ drop_reason: null, is_sent: true, message_id: "m1" }] });
};

/** What reached Twitch beyond the login check before a write. */
const writes = (sent: readonly Sent[]) =>
  sent.filter(({ method }) => method !== "GET");

/**
 * The worker's sending functions as it serves them, behind guard() with a rules worker that
 * answers `answer`, or with no guard at all when `answer` is undefined; approval-gate's receipts
 * standing in. Calls from the test come from the agent harness.
 */
const guarded = (answer: Answer | undefined) => {
  const asked: (typeof decide.input.Type)[] = [];
  const rules = implement(decide, (question) =>
    Effect.sync(() => {
      asked.push(question);
      return answer ?? permissive;
    })
  );
  const sending = serve(...sendsLive).pipe(
    Layer.provide(settings.of(SETTINGS))
  );
  const stand = withConnect(
    Layer.mergeAll(
      answer === undefined
        ? sending
        : sending.pipe(Layer.provide(guard({ timeout: "1 second" }))),
      serve(
        rules,
        gate.consume,
        ...socialLive,
        ...refusingLive,
        ...refusingWritesLive
      ).pipe(Layer.provide(settings.of(SETTINGS)))
    ),
    helix,
    {
      account: { identity: { id: VIEWER, name: "viewer" }, scopes: SCOPES },
      caller: { worker: "harness" },
      service: service.service,
    }
  );
  return { ...stand, asked };
};

const held: Answer = {
  decision: "hold",
  evaluated: ["sends-wait:hold"],
  reason: "a chat message in the person's name waits for a person",
  rule: "sends-wait",
};

const standing: Answer = {
  decision: "continue",
  evaluated: ["chat-always:continue"],
  reason: "a rule lets every chat message through",
  rule: "chat-always",
};

const permissive: Answer = {
  decision: "continue",
  evaluated: ["mode:allow-all:continue"],
  reason: "the session's mode lets every call through without asking",
  rule: "mode:allow-all",
};

const hi = {
  account: "work",
  channel_id: "11",
  channel_login: "alpha",
  message: "hi",
};

/** Whether a call was refused for want of the person's approval, and why. */
const refusedFor = (
  result: { readonly _tag: string; readonly failure?: unknown },
  reason: string
) =>
  result._tag === "Failure" &&
  result.failure instanceof NeedsPersonApproval &&
  result.failure.reason === reason;

await test("a hold alone sends no chat message: the call is refused before Twitch is asked", async () => {
  gate.clear();
  const { asked, run, sent } = guarded(held);
  const result = await run(call(sendChat, hi, fromSession));
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "held");
  assert.equal(sent.length, 0);
  // The rules were told it is a write, for the account it acts for.
  assert.deepEqual(asked[0]?.facts, { account: "work", effect: "write" });
  assert.equal(asked[0]?.function, "twitch::chat::send");
});

await test("a hold alone makes no clip either", async () => {
  gate.clear();
  const { run, sent } = guarded(held);
  const result = await run(
    call(createClip, { channel_id: "11", channel_login: "alpha" }, fromSession)
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "held");
  assert.equal(sent.length, 0);
});

await test("a standing allow rule sends no chat message or clip: it leaves no receipt", async () => {
  gate.clear();
  const { run, sent } = guarded(standing);
  gate.decide("allow_rule", "s_1", sendChat.id, hi);
  const chat = await run(call(sendChat, hi, fromSession));
  const clip = await run(
    call(
      createClip,
      { account: "work", channel_id: "11", channel_login: "alpha" },
      fromSession
    )
  );
  assert.ok(refusedFor(chat, "not_allowed"));
  assert.ok(refusedFor(clip, "not_allowed"));
  assert.equal(sent.length, 0);
});

await test("a permissive mode sends nothing either: every call let through, none approved", async () => {
  gate.clear();
  const { run, sent } = guarded(permissive);
  const clipping = { channel_id: "11", channel_login: "alpha" };
  gate.decide("full", "s_1", sendChat.id, hi);
  gate.decide("full", "s_1", createClip.id, clipping);
  const chat = await run(call(sendChat, hi, fromSession));
  const clip = await run(call(createClip, clipping, fromSession));
  assert.ok(refusedFor(chat, "not_allowed"));
  assert.ok(refusedFor(clip, "not_allowed"));
  assert.equal(sent.length, 0);
});

await test("with no guard at all, nothing is sent or spent without the person's approval", async () => {
  gate.clear();
  const { run, sent } = guarded(undefined);
  const results = await Promise.all([
    run(call(sendChat, hi, fromSession)),
    run(
      call(
        createClip,
        { channel_id: "11", channel_login: "alpha" },
        fromSession
      )
    ),
  ]);
  for (const result of results) {
    assert.ok(refusedFor(result, "not_allowed"));
  }
  assert.equal(sent.length, 0);
});

await test("an approval is for exactly its channel and text, and is used once", async () => {
  gate.clear();
  const { run, sent } = guarded(standing);
  const approved = { ...hi, message: "hello there" };
  gate.allow(sendChat, approved, "s_1");
  const other = await run(
    call(sendChat, { ...hi, message: "hello" }, fromSession)
  );
  const elsewhere = await run(
    call(sendChat, { ...approved, channel_id: "22" }, fromSession)
  );
  assert.ok(
    refusedFor(elsewhere, "arguments_changed"),
    "approved one channel, asked to write in another"
  );
  assert.ok(
    refusedFor(other, "arguments_changed"),
    "approved one text, asked to send another"
  );
  const first = await run(call(sendChat, approved, fromSession));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.sent, true);
  const again = await run(call(sendChat, approved, fromSession));
  assert.ok(
    refusedFor(again, "allow_used"),
    "the same approval does not send twice"
  );
  assert.equal(writes(sent).length, 1);
});

await test("a clip is made once on an exact allow; other arguments or a second use make none", async () => {
  gate.clear();
  const { run, sent } = guarded(standing);
  const clipping = {
    channel_id: "11",
    channel_login: "alpha",
    duration_seconds: 20,
  };
  gate.allow(createClip, clipping, "s_1");
  const longer = await run(
    call(createClip, { ...clipping, duration_seconds: 60 }, fromSession)
  );
  assert.ok(refusedFor(longer, "arguments_changed"));
  const first = await run(call(createClip, clipping, fromSession));
  assert.ok(first._tag === "Success");
  const again = await run(call(createClip, clipping, fromSession));
  assert.ok(refusedFor(again, "allow_used"));
  assert.equal(writes(sent).length, 1);
});

await test("a login that does not name the channel's id sends nothing, even approved", async () => {
  gate.clear();
  const { run, sent } = guarded(standing);
  const mislabelled = { ...hi, channel_login: "beta" };
  gate.allow(sendChat, mislabelled, "s_1");
  const result = await run(call(sendChat, mislabelled, fromSession));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof WrongChannel
  );
  assert.match(result.failure.message, /that id is twitch\.tv\/alpha/u);
  assert.equal(writes(sent).length, 0);
});

await test("a clip, a reply and an id Twitch does not know are checked the same way", async () => {
  gate.clear();
  const { run, sent } = guarded(standing);
  const clip = { channel_id: "11", channel_login: "beta" };
  const reply = { ...hi, channel_login: "beta", reply_to: "m0" };
  const unknown = { ...hi, channel_id: "99", channel_login: "alpha" };
  gate.allow(createClip, clip, "s_1");
  gate.allow(sendChat, reply, "s_1");
  gate.allow(sendChat, unknown, "s_1");
  const results = [
    await run(call(createClip, clip, fromSession)),
    await run(call(sendChat, reply, fromSession)),
    await run(call(sendChat, unknown, fromSession)),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof WrongChannel
    );
  }
  assert.ok(results[2]?._tag === "Failure");
  assert.match(String(results[2].failure), /Twitch knows no channel/u);
  assert.equal(writes(sent).length, 0);
});

/** The writes that cannot run here, each as an agent would call it. */
const whisper = { message: "hi", to_user_id: "22", to_user_login: "beta" };
const reward = {
  channel_id: "11",
  channel_login: "alpha",
  cost: 500,
  reward_id: "r1",
};
const bits = { bits: 100, channel_id: "11", channel_login: "alpha" };
const sub = { channel_id: "11", channel_login: "alpha", tier: "1000" as const };
const follow = { channel_id: "11", channel_login: "alpha", following: true };
const bet = {
  channel_id: "11",
  channel_login: "alpha",
  outcome_id: "o1",
  points: 100,
  prediction_id: "p1",
};

/** Calls each of them once, as the agent harness. */
const callWrites = async (run: ReturnType<typeof guarded>["run"]) =>
  await Promise.all([
    run(call(sendWhisper, whisper, fromSession)),
    run(call(redeemReward, reward, fromSession)),
    run(call(cheer, bits, fromSession)),
    run(call(buySubscription, sub, fromSession)),
    run(call(setFollowing, follow, fromSession)),
    run(call(predict, bet, fromSession)),
  ]);

/** Under the rules answering `answer` (no guard when undefined), each refuses with its route. */
const refusesUnder = async (name: string, answer: Answer | undefined) => {
  await test(`under ${name}, a whisper, a follow, a prediction, a redemption, a cheer and a sub refuse with NotOffered and send nothing`, async () => {
    gate.clear();
    const { run, sent } = guarded(answer);
    for (const result of await callWrites(run)) {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered
      );
    }
    assert.equal(sent.length, 0);
  });
};

await refusesUnder("a hold", held);
await refusesUnder("a standing allow rule", standing);
await refusesUnder("a permissive mode", permissive);
await refusesUnder("no guard", undefined);

await test("with the person's exact allow, they still refuse with NotOffered, and no allow is spent", async () => {
  gate.clear();
  const { run, sent } = guarded(standing);
  gate.allow(sendWhisper, whisper, "s_1");
  gate.allow(redeemReward, reward, "s_1");
  gate.allow(cheer, bits, "s_1");
  gate.allow(buySubscription, sub, "s_1");
  gate.allow(setFollowing, follow, "s_1");
  gate.allow(predict, bet, "s_1");
  const allowed = gate.size;
  for (const result of await callWrites(run)) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
  }
  assert.equal(gate.size, allowed);
  assert.equal(sent.length, 0);
});

await test("what the person reads quotes the text so its own quotes cannot be misread", async () => {
  const { run } = guarded(standing);
  const chat = await run(
    call(describeSendChat, {
      arguments: { ...hi, message: 'say "yes" in chat' },
    })
  );
  assert.ok(chat._tag === "Success");
  assert.equal(
    chat.success.summary,
    'Write "say \\"yes\\" in chat" in the chat of twitch.tv/alpha, from account work'
  );
  const clip = await run(
    call(describeCreateClip, {
      arguments: { channel_id: "11", channel_login: "alpha", title: "Wow" },
    })
  );
  assert.ok(clip._tag === "Success");
  assert.equal(
    clip.success.summary,
    'Publish a public clip, under your name, of the last 30 seconds of alpha\'s stream, titled "Wow", from the default account'
  );
  const gift = await run(
    call(describeBuySubscription, {
      arguments: {
        channel_id: "11",
        channel_login: "alpha",
        gift_to_user_login: "beta",
        tier: "2000",
      },
    })
  );
  assert.ok(gift._tag === "Success");
  assert.equal(
    gift.success.summary,
    "Gift beta a sub to twitch.tv/alpha at tier 2, paid with the saved payment method of the default account; Twitch's checkout shows the price, which this worker does not know"
  );
  const wager = await run(
    call(describePredict, {
      arguments: {
        account: "work",
        channel_id: "11",
        channel_login: "alpha",
        outcome_id: "o1",
        points: 250,
        prediction_id: "p1",
      },
    })
  );
  assert.ok(wager._tag === "Success");
  assert.equal(
    wager.success.summary,
    "Put 250 channel points on outcome o1 of prediction p1 in twitch.tv/alpha, from account work"
  );
  const redemption = await run(
    call(describeRedeemReward, {
      arguments: {
        channel_id: "11",
        channel_login: "alpha",
        cost: 500,
        reward_id: "r1",
        text: "hi",
      },
    })
  );
  assert.ok(redemption._tag === "Success");
  assert.equal(
    redemption.success.summary,
    'Spend 500 channel points on reward r1 in twitch.tv/alpha, writing "hi", from the default account'
  );
  const unfollow = await run(
    call(describeSetFollowing, {
      arguments: { channel_id: "11", channel_login: "alpha", following: false },
    })
  );
  assert.ok(unfollow._tag === "Success");
  assert.equal(
    unfollow.success.summary,
    "Unfollow twitch.tv/alpha, whose owner sees it, from the default account"
  );
});
