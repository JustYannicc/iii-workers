// The writes in the person's name, and what the person approving one would read. Patreon's API
// offers none of them, so each says so in its contract (`refuses`) and refuses with NotOffered
// first, naming its route: the handler asks approval-gate for nothing and spends no allow on a call
// that cannot run. Each is marked onBehalf and has its describe line.
import { implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";
import { idAsShown, quotedName, quotedText } from "person-approval/line";
import { NotOffered } from "watching/backend";

import { choosePaymentMethod } from "./account.ts";
import {
  describeBlock,
  describeBuy,
  describeCancelMembership,
  describeChangeTier,
  describeChoosePaymentMethod,
  describeCreateComment,
  describeDeleteComment,
  describeGiftMembership,
  describeJoinMembership,
  describePay,
  describeSendChat,
  describeSendMessage,
  describeSetLike,
  describeUnblock,
  describeUpdateComment,
} from "./describe.ts";
import { REFUSALS } from "./refusals.ts";
import type { Elsewhere } from "./refusals.ts";
import { service } from "./service.ts";
import {
  block,
  createComment,
  deleteComment,
  sendChat,
  sendMessage,
  setLike,
  unblock,
  updateComment,
} from "./social.ts";
import {
  buy,
  cancelMembership,
  changeTier,
  giftMembership,
  joinMembership,
  pay,
} from "./writes.ts";

/** NotOffered for why it is done elsewhere: what each write answers until its route is built. */
const notOffered = (why: Elsewhere) => () =>
  new NotOffered({ ...why, service: service.id });

/**
 * Every write refuses first: its contract says why (`refuses`), and its handler is person-approval's
 * refusing, which puts that on the wide event and answers NotOffered, asking approval-gate nothing.
 */
export const writesLive = [
  implement(
    joinMembership,
    refusing(joinMembership, notOffered(REFUSALS.join))
  ),
  implement(changeTier, refusing(changeTier, notOffered(REFUSALS.changeTier))),
  implement(
    cancelMembership,
    refusing(cancelMembership, notOffered(REFUSALS.cancel))
  ),
  implement(pay, refusing(pay, notOffered(REFUSALS.pay))),
  implement(buy, refusing(buy, notOffered(REFUSALS.buy))),
  implement(
    giftMembership,
    refusing(giftMembership, notOffered(REFUSALS.gift))
  ),
  implement(
    choosePaymentMethod,
    refusing(choosePaymentMethod, notOffered(REFUSALS.paymentMethod))
  ),
  implement(
    createComment,
    refusing(createComment, notOffered(REFUSALS.comment))
  ),
  implement(
    updateComment,
    refusing(updateComment, notOffered(REFUSALS.commentChange))
  ),
  implement(
    deleteComment,
    refusing(deleteComment, notOffered(REFUSALS.commentChange))
  ),
  implement(setLike, refusing(setLike, notOffered(REFUSALS.like))),
  implement(sendMessage, refusing(sendMessage, notOffered(REFUSALS.message))),
  implement(sendChat, refusing(sendChat, notOffered(REFUSALS.chat))),
  implement(block, refusing(block, notOffered(REFUSALS.block))),
  implement(unblock, refusing(unblock, notOffered(REFUSALS.block))),
] as const;

/** Which account the call acts for, as the person reads it. */
const whose = (account: string | undefined) =>
  account === undefined
    ? "the default Patreon account"
    : `Patreon account ${quotedName(account)}`;

/** What a membership pays each period, in the campaign's currency, as the arguments say. */
const paying = (cents: number | undefined) =>
  cents === undefined
    ? "at the tier's price"
    : `paying ${(cents / 100).toFixed(2)} in the campaign's currency each period`;

/** The tier a call names, or what it means when it names none. */
const tier = (id: string | undefined, otherwise: string) =>
  id === undefined ? otherwise : `tier ${idAsShown(id)}`;

export const describesLive = [
  implementDescription(
    describeJoinMembership,
    ({ account, amount_cents, campaign_id, tier_id }) =>
      `Join creator campaign ${idAsShown(campaign_id)} at ${tier(tier_id, "the free membership")}, ${paying(amount_cents)}, from ${whose(account)}`
  ),
  implementDescription(
    describeChangeTier,
    ({ account, amount_cents, campaign_id, tier_id }) =>
      `Move the membership of campaign ${idAsShown(campaign_id)} to ${tier(tier_id, "its current tier")}, ${paying(amount_cents)}; an upgrade is charged at once, from ${whose(account)}`
  ),
  implementDescription(
    describeCancelMembership,
    ({ account, campaign_id }) =>
      `End the membership of campaign ${idAsShown(campaign_id)}, from ${whose(account)}`
  ),
  implementDescription(
    describePay,
    ({ account, campaign_id }) =>
      `Pay what the membership of campaign ${idAsShown(campaign_id)} owes now, with the saved payment method, from ${whose(account)}`
  ),
  implementDescription(
    describeBuy,
    ({ account, campaign_id, product_id }) =>
      `Buy product ${idAsShown(product_id)} from the shop of campaign ${idAsShown(campaign_id)}, with the saved payment method, from ${whose(account)}`
  ),
  implementDescription(
    describeGiftMembership,
    ({ account, campaign_id, months, tier_id }) =>
      `Buy ${months} months of tier ${idAsShown(tier_id)} of campaign ${idAsShown(campaign_id)} for someone else, from ${whose(account)}`
  ),
  implementDescription(
    describeChoosePaymentMethod,
    ({ account, campaign_id, payment_method_id }) =>
      `Pay ${campaign_id === undefined ? "every membership" : `the membership of campaign ${idAsShown(campaign_id)}`} with payment method ${idAsShown(payment_method_id)}, from ${whose(account)}`
  ),
  implementDescription(
    describeCreateComment,
    ({ account, body, post_id, reply_to }) =>
      `Comment ${quotedText(body)} ${reply_to === undefined ? `under post ${idAsShown(post_id)}` : `in answer to comment ${idAsShown(reply_to)} under post ${idAsShown(post_id)}`}, as ${whose(account)}`
  ),
  implementDescription(
    describeUpdateComment,
    ({ account, body, comment_id }) =>
      `Change comment ${idAsShown(comment_id)} to ${quotedText(body)}, as ${whose(account)}`
  ),
  implementDescription(
    describeDeleteComment,
    ({ account, comment_id }) =>
      `Delete comment ${idAsShown(comment_id)}, as ${whose(account)}`
  ),
  implementDescription(
    describeSetLike,
    ({ account, comment_id, liked, post_id }) =>
      `${liked ? "Like" : "Take back the like of"} ${[post_id === undefined ? undefined : `post ${idAsShown(post_id)}`, comment_id === undefined ? undefined : `comment ${idAsShown(comment_id)}`].filter((each) => each !== undefined).join(" and ") || "nothing named"}, as ${whose(account)}`
  ),
  implementDescription(
    describeSendMessage,
    ({ account, body, campaign_id }) =>
      `Send the creator of campaign ${idAsShown(campaign_id)} the message ${quotedText(body)}, as ${whose(account)}`
  ),
  implementDescription(
    describeSendChat,
    ({ account, body, chat_id }) =>
      `Post ${quotedText(body)} in chat ${idAsShown(chat_id)}, as ${whose(account)}`
  ),
  implementDescription(
    describeBlock,
    ({ account, user_id }) =>
      `Block user ${idAsShown(user_id)}, as ${whose(account)}`
  ),
  implementDescription(
    describeUnblock,
    ({ account, user_id }) =>
      `Unblock user ${idAsShown(user_id)}, as ${whose(account)}`
  ),
] as const;
