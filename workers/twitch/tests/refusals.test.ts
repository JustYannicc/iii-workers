// What a person does on twitch.tv that Helix gives this worker no request for, against a stand-in
// connect: each refuses with NotOffered, naming its route, and sends nothing; those that spend or
// act on someone else stay refused on the person's exact allow, which is not spent, and say in
// words what the person would approve.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  buyBits,
  buyTurbo,
  changeAccountSettings,
  claimDrop,
  claimPrimeLoot,
  describeBuyBits,
  describeChangeAccountSettings,
  describeUpdateChannel,
  describeUseExtension,
  describeVotePoll,
  describeBuyTurbo,
  describeDonateToCharity,
  describeModerate,
  describePrimeSubscribe,
  describeSendReport,
  donateToCharity,
  followCategory,
  getBits,
  getHypeTrain,
  listDrops,
  listPrimeLoot,
  moderate,
  NotOffered,
  playVideo,
  primeSubscribe,
  sendReport,
  setNotifications,
  updateChannel,
  useExtension,
} from "../src/contracts.ts";
import { fromSession, gate, ok, twitch } from "./fixtures.ts";

const channel = { channel_id: "11", channel_login: "alpha" };
const donation = { ...channel, amount: "12.50", currency: "EUR" };
const report = {
  about: "stream" as const,
  reason: "spam",
  user_id: "22",
  user_login: "beta",
};
const extension = { ...channel, extension_id: "e1" };
const timeout = {
  ...channel,
  action: "timeout" as const,
  duration_seconds: 60,
  user_id: "22",
  user_login: "beta",
};

await test("each refuses with NotOffered, naming its route, and sends nothing; an exact allow is not spent", async () => {
  gate.clear();
  const { run, sent } = twitch(() => ok({}));
  gate.allow(buyBits, { bits: 100 }, "s_1");
  gate.allow(buyTurbo, {}, "s_1");
  gate.allow(primeSubscribe, channel, "s_1");
  gate.allow(donateToCharity, donation, "s_1");
  gate.allow(sendReport, report, "s_1");
  gate.allow(moderate, timeout, "s_1");
  gate.allow(updateChannel, { title: "Live now" }, "s_1");
  gate.allow(useExtension, extension, "s_1");
  gate.allow(changeAccountSettings, { setting: "password" }, "s_1");
  const allowed = gate.size;
  const results = await Promise.all([
    run(call(getBits, {})),
    run(call(buyBits, { bits: 100 }, fromSession)),
    run(call(buyTurbo, {}, fromSession)),
    run(call(primeSubscribe, channel, fromSession)),
    run(call(donateToCharity, donation, fromSession)),
    run(call(listDrops, {})),
    run(call(claimDrop, { drop_id: "d1" })),
    run(call(listPrimeLoot, {})),
    run(call(claimPrimeLoot, { offer_id: "o1" })),
    run(call(sendReport, report, fromSession)),
    run(call(setNotifications, { channel_id: "11", notify: true })),
    run(call(followCategory, { category_id: "509658", following: true })),
    run(call(getHypeTrain, { channel_id: "11" })),
    run(call(playVideo, { url: "https://www.twitch.tv/videos/1" })),
    run(call(moderate, timeout, fromSession)),
    run(call(updateChannel, { title: "Live now" }, fromSession)),
    run(call(useExtension, extension, fromSession)),
    run(call(changeAccountSettings, { setting: "password" }, fromSession)),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.equal(result.failure.service, "twitch");
    assert.notEqual(result.failure.route, "");
  }
  assert.equal(gate.size, allowed);
  assert.equal(sent.length, 0);
  gate.clear();
});

await test("what the person would approve names the channel or user in words, and how much", async () => {
  const { run } = twitch(() => ok({}));
  const summaries = await Promise.all(
    [
      run(call(describeBuyBits, { arguments: { bits: 500 } })),
      run(call(describeBuyTurbo, { arguments: { account: "work" } })),
      run(call(describePrimeSubscribe, { arguments: channel })),
      run(call(describeDonateToCharity, { arguments: donation })),
      run(call(describeSendReport, { arguments: report })),
      run(call(describeModerate, { arguments: timeout })),
      run(
        call(describeModerate, {
          arguments: { ...timeout, action: "ban", reason: "spam" },
        })
      ),
      run(
        call(describeVotePoll, {
          arguments: { ...channel, choice_id: "c1", poll_id: "p1" },
        })
      ),
      run(
        call(describeUpdateChannel, {
          arguments: { category_id: "509658", title: "Live now" },
        })
      ),
      run(call(describeUseExtension, { arguments: extension })),
      run(
        call(describeChangeAccountSettings, {
          arguments: { setting: "display_name" },
        })
      ),
    ].map(async (asked) => {
      const result = await asked;
      assert.ok(result._tag === "Success");
      return result.success.summary;
    })
  );
  assert.deepEqual(summaries, [
    "Buy 500 Bits, paid with the saved payment method of the default account; Twitch's checkout shows the price, which this worker does not know",
    "Buy Twitch Turbo, renewed every month, paid with the saved payment method of account work; Twitch's checkout shows the price, which this worker does not know",
    "Spend this month's Prime sub of the default account on twitch.tv/alpha: Prime gives one a month",
    "Donate 12.50 EUR to the charity twitch.tv/alpha raises for, paid with the saved payment method of the default account",
    'Report twitch.tv/beta\'s stream to Twitch, saying "spam", from the default account',
    "Time out beta for 60 seconds in twitch.tv/alpha's chat, as a moderator, from the default account",
    'Ban beta from twitch.tv/alpha\'s chat, saying "spam", as a moderator, from the default account',
    "Vote for choice c1 in poll p1 in twitch.tv/alpha, whose count everyone there sees, from the default account",
    'Change the channel of the default account: title "Live now", category 509658, which every viewer and follower sees',
    "Use extension e1 in twitch.tv/alpha, which can spend Bits of the default account; this worker does not know how many",
    "Change the display name of the default account on Twitch, which others see",
  ]);
});
