/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a patron does on patreon.com with their money or memberships: join a creator, change tier,
// end a membership, pay, buy from a shop, give a membership. With choosing a payment method
// (account.ts) and what reaches other people (social.ts), they are one class: each spends the
// person's money, ends what they paid for, or reaches another person. Each is a write for the rules
// (guard facts), which goes ahead only on a person's recorded allow for exactly its arguments, used
// once; a held call, a standing rule or a permissive mode is not one. Patreon's API offers none of
// them, so each fails with NotOffered naming the route, whatever the rules answer
// (tests/approval.test.ts).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { choosePaymentMethod } from "./account.ts";
import { Purchase } from "./reads.ts";
import { REFUSALS } from "./refusals.ts";
import { service } from "./service.ts";
import {
  campaignId,
  Membership,
  optional,
  PatreonId,
  Refusal,
  refusing,
  write,
} from "./shapes.ts";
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

const { account } = service;

const amount = optional(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(100)),
  "What to pay each period, in cents of the campaign's currency; the tier's price unless given."
);

export const joinMembership = defineFunction({
  ...write,
  description: refusing(
    "Joins a creator on Patreon at a tier, paying with the person's saved payment method. Spends money.",
    REFUSALS.join
  ),
  error: Refusal,
  id: "patreon::memberships::create",
  input: Schema.Struct({
    account,
    amount_cents: amount,
    campaign_id: campaignId,
    tier_id: optional(
      PatreonId,
      "The tier to join; the free membership unless given."
    ),
  }),
  output: Membership,
});

export const changeTier = defineFunction({
  ...write,
  description: refusing(
    "Moves a membership to another tier or amount. An upgrade charges the difference at once. Spends money.",
    REFUSALS.changeTier
  ),
  error: Refusal,
  id: "patreon::memberships::update",
  input: Schema.Struct({
    account,
    amount_cents: amount,
    campaign_id: campaignId,
    tier_id: optional(
      PatreonId,
      "The tier to move to; the current one unless given."
    ),
  }),
  output: Membership,
});

export const cancelMembership = defineFunction({
  ...write,
  description: refusing(
    "Ends a membership: a paid one stops charging and keeps access until the paid period ends; a free one ends at once.",
    REFUSALS.cancel
  ),
  error: Refusal,
  id: "patreon::memberships::delete",
  input: Schema.Struct({ account, campaign_id: campaignId }),
  output: Schema.Struct({
    access_until: optional(
      Schema.String,
      "For a paid membership, when the paid access ends."
    ),
    campaign_id: PatreonId,
  }),
});

export const pay = defineFunction({
  ...write,
  description: refusing(
    "Pays what a membership owes now, such as a declined charge Patreon is retrying, with the person's saved payment method. Spends money.",
    REFUSALS.pay
  ),
  error: Refusal,
  id: "patreon::payments::create",
  input: Schema.Struct({ account, campaign_id: campaignId }),
  output: Schema.Struct({
    amount_cents: Schema.Int,
    campaign_id: PatreonId,
    status: Schema.String.annotate({
      description: "Patreon's word for how it went, such as Paid.",
    }),
  }),
});

export const buy = defineFunction({
  ...write,
  description: refusing(
    "Buys a product from a creator's shop, paying with the person's saved payment method. Spends money.",
    REFUSALS.buy
  ),
  error: Refusal,
  id: "patreon::purchases::create",
  input: Schema.Struct({
    account,
    campaign_id: campaignId,
    product_id: PatreonId.annotate({
      description: "The product, from the creator's shop.",
    }),
  }),
  output: Purchase,
});

export const giftMembership = defineFunction({
  ...write,
  description: refusing(
    "Buys a membership of a creator for someone else, for some months, and answers the link that gives it. Spends money.",
    REFUSALS.gift
  ),
  error: Refusal,
  id: "patreon::gifts::create",
  input: Schema.Struct({
    account,
    campaign_id: campaignId,
    months: Schema.Int.check(
      Schema.isBetween({ maximum: 12, minimum: 1 })
    ).annotate({
      description: "How many months it covers.",
    }),
    tier_id: PatreonId.annotate({ description: "The tier it gives." }),
  }),
  output: Schema.Struct({
    amount_cents: Schema.Int,
    campaign_id: PatreonId,
    id: PatreonId,
    link: Schema.String.annotate({
      description: "What the person passes on to whoever it is for.",
    }),
    months: Schema.Int,
  }),
});

/** Every write a person approves, in the order the README's table lists them. */
export const APPROVAL_WRITES = [
  joinMembership,
  changeTier,
  cancelMembership,
  pay,
  buy,
  giftMembership,
  choosePaymentMethod,
  createComment,
  updateComment,
  deleteComment,
  setLike,
  sendMessage,
  sendChat,
  block,
  unblock,
] as const;
