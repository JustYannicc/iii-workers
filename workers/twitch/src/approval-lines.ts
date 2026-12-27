// What the person reads when approving one of the writes that refuse here (src/refusals.ts):
// what, to whom or where, from which account, how much. Each line changes nothing.
import { implementDescription } from "person-approval";
import { idAsShown, quotedName, quotedText } from "person-approval/line";

import type {
  buyBits,
  buyTurbo,
  donateToCharity,
  primeSubscribe,
} from "./contracts-purchases.ts";
import {
  describeBuyBits,
  describeBuyTurbo,
  describeDonateToCharity,
  describePrimeSubscribe,
} from "./contracts-purchases.ts";
import type {
  buySubscription,
  cheer,
  predict,
  redeemReward,
  sendWhisper,
  setFollowing,
  votePoll,
} from "./contracts-refusals.ts";
import {
  describeBuySubscription,
  describeCheer,
  describePredict,
  describeRedeemReward,
  describeSendWhisper,
  describeSetFollowing,
  describeVotePoll,
} from "./contracts-refusals.ts";
import type {
  changeAccountSettings,
  moderate,
  sendReport,
  updateChannel,
  useExtension,
} from "./contracts-site.ts";
import {
  describeChangeAccountSettings,
  describeModerate,
  describeSendReport,
  describeUpdateChannel,
  describeUseExtension,
} from "./contracts-site.ts";
import { asAccount } from "./social.ts";

/** What the person approving one reads: what, to whom or where, from which account, how much. */
export const describedLive = [
  implementDescription(
    describeSetFollowing,
    ({ account, channel_login, following }: typeof setFollowing.input.Type) =>
      `${following ? "Follow" : "Unfollow"} twitch.tv/${channel_login}, whose owner sees it, from ${asAccount(account)}`
  ),
  implementDescription(
    describePredict,
    ({
      account,
      channel_login,
      outcome_id,
      points,
      prediction_id,
    }: typeof predict.input.Type) =>
      `Put ${points} channel points on outcome ${idAsShown(outcome_id)} of prediction ${idAsShown(prediction_id)} in twitch.tv/${channel_login}, from ${asAccount(account)}`
  ),
  implementDescription(
    describeSendWhisper,
    ({ account, message, to_user_login }: typeof sendWhisper.input.Type) =>
      `Whisper ${quotedText(message)} to ${to_user_login} on Twitch, from ${asAccount(account)}`
  ),
  implementDescription(
    describeRedeemReward,
    ({
      account,
      channel_login,
      cost,
      reward_id,
      text,
    }: typeof redeemReward.input.Type) =>
      `Spend ${cost} channel points on reward ${idAsShown(reward_id)} in twitch.tv/${channel_login}${text === undefined ? "" : `, writing ${quotedText(text)}`}, from ${asAccount(account)}`
  ),
  implementDescription(
    describeCheer,
    ({ account, bits, channel_login, message }: typeof cheer.input.Type) =>
      `Cheer ${bits} Bits in twitch.tv/${channel_login}'s chat${message === undefined ? "" : `, writing ${quotedText(message)}`}, from ${asAccount(account)}`
  ),
  implementDescription(
    describeBuySubscription,
    ({
      account,
      channel_login,
      gift_to_user_login,
      tier,
    }: typeof buySubscription.input.Type) =>
      `${gift_to_user_login === undefined ? "Subscribe to" : `Gift ${gift_to_user_login} a sub to`} twitch.tv/${channel_login} at tier ${Number(tier) / 1000}, paid with the saved payment method of ${asAccount(account)}; Twitch's checkout shows the price, which this worker does not know`
  ),
  implementDescription(
    describeBuyBits,
    ({ account, bits }: typeof buyBits.input.Type) =>
      `Buy ${bits} Bits, paid with the saved payment method of ${asAccount(account)}; Twitch's checkout shows the price, which this worker does not know`
  ),
  implementDescription(
    describeBuyTurbo,
    ({ account }: typeof buyTurbo.input.Type) =>
      `Buy Twitch Turbo, renewed every month, paid with the saved payment method of ${asAccount(account)}; Twitch's checkout shows the price, which this worker does not know`
  ),
  implementDescription(
    describePrimeSubscribe,
    ({ account, channel_login }: typeof primeSubscribe.input.Type) =>
      `Spend this month's Prime sub of ${asAccount(account)} on twitch.tv/${channel_login}: Prime gives one a month`
  ),
  implementDescription(
    describeDonateToCharity,
    ({
      account,
      amount,
      channel_login,
      currency,
    }: typeof donateToCharity.input.Type) =>
      `Donate ${amount} ${currency} to the charity twitch.tv/${channel_login} raises for, paid with the saved payment method of ${asAccount(account)}`
  ),
  implementDescription(
    describeSendReport,
    ({ about, account, reason, user_login }: typeof sendReport.input.Type) =>
      `Report twitch.tv/${user_login}${REPORTED[about]} to Twitch, saying ${quotedText(reason)}, from ${asAccount(account)}`
  ),
  implementDescription(
    describeModerate,
    (input: typeof moderate.input.Type) =>
      `${MODERATING[input.action](input)}${input.reason === undefined ? "" : `, saying ${quotedText(input.reason)}`}, as a moderator, from ${asAccount(input.account)}`
  ),
  implementDescription(
    describeVotePoll,
    ({
      account,
      channel_login,
      choice_id,
      poll_id,
    }: typeof votePoll.input.Type) =>
      `Vote for choice ${idAsShown(choice_id)} in poll ${idAsShown(poll_id)} in twitch.tv/${channel_login}, whose count everyone there sees, from ${asAccount(account)}`
  ),
  implementDescription(
    describeUpdateChannel,
    ({ account, category_id, title }: typeof updateChannel.input.Type) =>
      `Change the channel of ${asAccount(account)}${title === undefined ? "" : `: title ${quotedName(title)}`}${category_id === undefined ? "" : `, category ${idAsShown(category_id)}`}, which every viewer and follower sees`
  ),
  implementDescription(
    describeUseExtension,
    ({
      account,
      channel_login,
      extension_id,
    }: typeof useExtension.input.Type) =>
      `Use extension ${idAsShown(extension_id)} in twitch.tv/${channel_login}, which can spend Bits of ${asAccount(account)}; this worker does not know how many`
  ),
  implementDescription(
    describeChangeAccountSettings,
    ({ account, setting }: typeof changeAccountSettings.input.Type) =>
      `Change the ${SETTINGS[setting][0]} of ${asAccount(account)} on Twitch${SETTINGS[setting][1] ? ", which others see" : ""}`
  ),
] as const;

/** An account setting, as the person reads it, and whether others see it. */
const SETTINGS = {
  banner: ["banner", true],
  display_name: ["display name", true],
  email: ["email address", false],
  password: ["password", false],
  picture: ["profile picture", true],
  two_factor: ["two-factor sign-in", false],
} as const;

/** What a report is about, as the person reads it after the user's address. */
const REPORTED = {
  chat: "'s messages in chat",
  stream: "'s stream",
  user: "",
} as const;

/** What a moderator's action does, as the person reads it. */
const MODERATING = {
  ban: ({ channel_login, user_login }: typeof moderate.input.Type) =>
    `Ban ${user_login} from twitch.tv/${channel_login}'s chat`,
  timeout: ({
    channel_login,
    duration_seconds,
    user_login,
  }: typeof moderate.input.Type) =>
    `Time out ${user_login} for ${duration_seconds ?? 600} seconds in twitch.tv/${channel_login}'s chat`,
  unban: ({ channel_login, user_login }: typeof moderate.input.Type) =>
    `Unban ${user_login} in twitch.tv/${channel_login}'s chat`,
} as const;
