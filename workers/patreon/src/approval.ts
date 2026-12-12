// The writes in the person's name, and what the person approving one would read. Patreon's API
// offers none of them, so each refuses with NotOffered first, naming its route: the handler asks
// approval-gate for nothing and spends no allow on a call that cannot run. Each is marked onBehalf
// and has its describe line.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, requirePersonApproval } from "person-approval";
import type { NotOffered } from "watching/backend";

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
import { REFUSALS, refused } from "./refusals.ts";
import type { Elsewhere } from "./refusals.ts";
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

/** A handler that refuses for why it is done elsewhere, before it asks approval-gate anything. */
const refusedBeforeApproval = <I, O, E, R>(
  contract: FunctionSpec<I, O, E | NotOffered>,
  why: Elsewhere,
  approval: Effect.Effect<unknown, E, R>
) =>
  implement(contract, () =>
    Effect.tap(
      refused(contract, why),
      // Unreachable: the line check:worker requires of an onBehalf handler.
      () => approval
    )
  );

export const writesLive = [
  refusedBeforeApproval(
    joinMembership,
    REFUSALS.join,
    requirePersonApproval(joinMembership)
  ),
  refusedBeforeApproval(
    changeTier,
    REFUSALS.changeTier,
    requirePersonApproval(changeTier)
  ),
  refusedBeforeApproval(
    cancelMembership,
    REFUSALS.cancel,
    requirePersonApproval(cancelMembership)
  ),
  refusedBeforeApproval(pay, REFUSALS.pay, requirePersonApproval(pay)),
  refusedBeforeApproval(buy, REFUSALS.buy, requirePersonApproval(buy)),
  refusedBeforeApproval(
    giftMembership,
    REFUSALS.gift,
    requirePersonApproval(giftMembership)
  ),
  refusedBeforeApproval(
    choosePaymentMethod,
    REFUSALS.paymentMethod,
    requirePersonApproval(choosePaymentMethod)
  ),
  refusedBeforeApproval(
    createComment,
    REFUSALS.comment,
    requirePersonApproval(createComment)
  ),
  refusedBeforeApproval(
    updateComment,
    REFUSALS.commentChange,
    requirePersonApproval(updateComment)
  ),
  refusedBeforeApproval(
    deleteComment,
    REFUSALS.commentChange,
    requirePersonApproval(deleteComment)
  ),
  refusedBeforeApproval(setLike, REFUSALS.like, requirePersonApproval(setLike)),
  refusedBeforeApproval(
    sendMessage,
    REFUSALS.message,
    requirePersonApproval(sendMessage)
  ),
  refusedBeforeApproval(
    sendChat,
    REFUSALS.chat,
    requirePersonApproval(sendChat)
  ),
  refusedBeforeApproval(block, REFUSALS.block, requirePersonApproval(block)),
  refusedBeforeApproval(
    unblock,
    REFUSALS.block,
    requirePersonApproval(unblock)
  ),
] as const;

/** Which account the call acts for, as the person reads it. */
const whose = (account: string | undefined) =>
  account === undefined
    ? "the default Patreon account"
    : `Patreon account ${account}`;

/** What a membership pays each period, in the campaign's currency, as the arguments say. */
const paying = (cents: number | undefined) =>
  cents === undefined
    ? "at the tier's price"
    : `paying ${(cents / 100).toFixed(2)} in the campaign's currency each period`;

/** The tier a call names, or what it means when it names none. */
const tier = (id: string | undefined, otherwise: string) =>
  id === undefined ? otherwise : `tier ${id}`;

const words = (body: string) => JSON.stringify(body);

export const describesLive = [
  implementDescription(
    describeJoinMembership,
    ({ account, amount_cents, campaign_id, tier_id }) =>
      `Join creator campaign ${campaign_id} at ${tier(tier_id, "the free membership")}, ${paying(amount_cents)}, from ${whose(account)}`
  ),
  implementDescription(
    describeChangeTier,
    ({ account, amount_cents, campaign_id, tier_id }) =>
      `Move the membership of campaign ${campaign_id} to ${tier(tier_id, "its current tier")}, ${paying(amount_cents)}; an upgrade is charged at once, from ${whose(account)}`
  ),
  implementDescription(
    describeCancelMembership,
    ({ account, campaign_id }) =>
      `End the membership of campaign ${campaign_id}, from ${whose(account)}`
  ),
  implementDescription(
    describePay,
    ({ account, campaign_id }) =>
      `Pay what the membership of campaign ${campaign_id} owes now, with the saved payment method, from ${whose(account)}`
  ),
  implementDescription(
    describeBuy,
    ({ account, campaign_id, product_id }) =>
      `Buy product ${product_id} from the shop of campaign ${campaign_id}, with the saved payment method, from ${whose(account)}`
  ),
  implementDescription(
    describeGiftMembership,
    ({ account, campaign_id, months, tier_id }) =>
      `Buy ${months} months of tier ${tier_id} of campaign ${campaign_id} for someone else, from ${whose(account)}`
  ),
  implementDescription(
    describeChoosePaymentMethod,
    ({ account, campaign_id, payment_method_id }) =>
      `Pay ${campaign_id === undefined ? "every membership" : `the membership of campaign ${campaign_id}`} with payment method ${payment_method_id}, from ${whose(account)}`
  ),
  implementDescription(
    describeCreateComment,
    ({ account, body, post_id, reply_to }) =>
      `Comment ${words(body)} ${reply_to === undefined ? `under post ${post_id}` : `in answer to comment ${reply_to} under post ${post_id}`}, as ${whose(account)}`
  ),
  implementDescription(
    describeUpdateComment,
    ({ account, body, comment_id }) =>
      `Change comment ${comment_id} to ${words(body)}, as ${whose(account)}`
  ),
  implementDescription(
    describeDeleteComment,
    ({ account, comment_id }) =>
      `Delete comment ${comment_id}, as ${whose(account)}`
  ),
  implementDescription(
    describeSetLike,
    ({ account, comment_id, liked, post_id }) =>
      `${liked ? "Like" : "Take back the like of"} ${[post_id === undefined ? undefined : `post ${post_id}`, comment_id === undefined ? undefined : `comment ${comment_id}`].filter((each) => each !== undefined).join(" and ") || "nothing named"}, as ${whose(account)}`
  ),
  implementDescription(
    describeSendMessage,
    ({ account, body, campaign_id }) =>
      `Send the creator of campaign ${campaign_id} the message ${words(body)}, as ${whose(account)}`
  ),
  implementDescription(
    describeSendChat,
    ({ account, body, chat_id }) =>
      `Post ${words(body)} in chat ${chat_id}, as ${whose(account)}`
  ),
  implementDescription(
    describeBlock,
    ({ account, user_id }) => `Block user ${user_id}, as ${whose(account)}`
  ),
  implementDescription(
    describeUnblock,
    ({ account, user_id }) => `Unblock user ${user_id}, as ${whose(account)}`
  ),
] as const;
