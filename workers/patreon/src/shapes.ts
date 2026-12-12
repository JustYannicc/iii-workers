/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes the patreon worker's functions share: a campaign, a tier, a membership, a post, and
// what any of them can fail with.
import { Id } from "connect/service";
import { Schema, Struct } from "effect";
import type { GuardFacts } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { NotOffered, NotPossible } from "watching/backend";

import { service } from "./service.ts";

/** A field that may be left out, with what it means. */
export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** A cursor to pass back for the next page; null on the last. */
export const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass back as cursor for the next page; null on the last page.",
});

/** What any Patreon function can fail with. The first two say what a person has to do. */
export const { Failure } = service;

/** An id as Patreon gives it: digits for campaigns, tiers and posts, a UUID for members. */
export const PatreonId = Id.annotate({
  description: "An id as Patreon gives it.",
});

/** The fields of a campaign a membership carries; patreon::campaigns::list has the rest. */
export const CAMPAIGN_SUMMARY = [
  "currency",
  "id",
  "image_small_url",
  "name",
  "url",
  "vanity",
] as const;

const Cents = Schema.Int;

/** A creator's campaign: their page on Patreon. */
export const Campaign = Schema.Struct({
  creation_name: optional(
    Schema.String,
    "What the creator makes, as in “is creating podcasts”."
  ),
  currency: optional(
    Schema.String,
    "The campaign's currency, which its members' amounts are in."
  ),
  has_rss: optional(
    Schema.Boolean,
    "Whether the creator offers members a private podcast feed."
  ),
  id: PatreonId,
  image_small_url: optional(Schema.String, "Its profile picture."),
  image_url: optional(Schema.String, "Its banner."),
  is_monthly: optional(
    Schema.Boolean,
    "True when members pay per month, false when per post."
  ),
  is_nsfw: optional(
    Schema.Boolean,
    "Whether the creator marked it as adult content."
  ),
  name: Schema.String,
  one_liner: optional(Schema.String, "The line under its name."),
  patron_count: optional(Schema.Int, "How many patrons it has."),
  pledge_url: optional(
    Schema.String,
    "Where to join or change tier, relative to patreon.com."
  ),
  published_at: optional(Schema.String, "When it was last published."),
  rss_feed_title: optional(Schema.String, "Its private feed's title."),
  summary: optional(Schema.String, "The creator's own words about it, HTML."),
  url: Schema.String.annotate({ description: "Its page on patreon.com." }),
  vanity: optional(Schema.String, "Its name in its address."),
});
export type Campaign = typeof Campaign.Type;

/** A tier of a campaign. */
export const Tier = Schema.Struct({
  amount_cents: optional(Cents, "Its price in US cents, as Patreon gives it."),
  id: PatreonId,
  title: Schema.String,
  url: optional(Schema.String, "Its page on patreon.com."),
});
export type Tier = typeof Tier.Type;

/** One of the person's memberships: what they pay one creator, for which tier, since when. */
export const Membership = Schema.Struct({
  campaign: Campaign.mapFields(Struct.pick(CAMPAIGN_SUMMARY)).annotate({
    description:
      "The creator's campaign; patreon::campaigns::list has the rest.",
  }),
  campaign_lifetime_support_cents: optional(
    Cents,
    "All the person has paid this creator, in the campaign's currency."
  ),
  currently_entitled_amount_cents: optional(
    Cents,
    "What the person's current pledge or payment covers, in the campaign's currency; 0 for a free membership."
  ),
  id: PatreonId,
  is_free_trial: optional(Schema.Boolean, "True during a free trial."),
  is_gifted: optional(Schema.Boolean, "True when someone gave it as a gift."),
  last_charge_date: optional(
    Schema.String,
    "When Patreon last tried to charge."
  ),
  last_charge_status: optional(
    Schema.String,
    "How that went, such as Paid or Declined."
  ),
  next_charge_date: optional(Schema.String, "When Patreon charges next."),
  patron_status: Schema.NullOr(Schema.String).annotate({
    description:
      "active_patron, declined_patron (a payment failed) or former_patron; null for a membership that never paid.",
  }),
  pledge_cadence: optional(
    Schema.Int,
    "Months between charges: 1 monthly, 12 yearly."
  ),
  pledge_relationship_start: optional(
    Schema.String,
    "When the person's current run of pledging began."
  ),
  tiers: optional(
    Schema.Array(Tier),
    "The tiers the membership gives today; left out when Patreon was not asked for tiers (setting tiers) or did not answer in time with them."
  ),
  will_pay_amount_cents: optional(
    Cents,
    "What the next charge will be, in the campaign's currency."
  ),
});
export type Membership = typeof Membership.Type;

export const PatronStatus = Schema.Literals([
  "active_patron",
  "declined_patron",
  "former_patron",
]);

/** A post on a creator's campaign. */
export const Post = Schema.Struct({
  campaign_id: PatreonId,
  embed_url: optional(Schema.String, "The video or audio it embeds."),
  id: PatreonId,
  is_paid: optional(
    Schema.Boolean,
    "True when it bills a pay-per-post membership."
  ),
  is_public: optional(Schema.Boolean, "True when anyone can see it."),
  published_at: optional(Schema.String, "When it was published."),
  title: Schema.String,
  url: Schema.String.annotate({ description: "The post on patreon.com." }),
});
export type Post = typeof Post.Type;

/** What a function that refuses fails with: connect's failures, NotOffered (another route), NotPossible. */
export const Refusal = Schema.Union([Failure, NotOffered, NotPossible]);

/** Paging, as every list here takes it. */
export const cursor = optional(
  Schema.String,
  "next_cursor from the previous page."
);
export const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
  "Most to return, 20 unless given."
);

/** A refusing function's description: what it is for, and why it fails with NotOffered. */
export const refusing = (does: string, why: { readonly reason: string }) =>
  `${does} It fails with NotOffered, which names the route that does it. Why: ${why.reason}`;

/** A write in the person's name, for the rules: which account, and that it changes something. */
export const write = {
  guard: {
    facts: ({ account: name }: { readonly account?: string }): GuardFacts =>
      name === undefined
        ? { effect: "write" }
        : { account: name, effect: "write" },
  },
};

/**
 * A write in the person's name that spends their money (`spends`) or reaches someone else as them
 * (`sends`), marked for person-approval: it declares NeedsPersonApproval, and approval-gate reads
 * what it would do from `<id>::describe`. Keep each in the deployment's approval-gate
 * `always_ask`.
 */
export const inTheirName = (onBehalf: "spends" | "sends", id: string) => ({
  ...write,
  approvalDescribe: describeId({ id }),
  error: Schema.Union([Failure, NotOffered, NotPossible, NeedsPersonApproval]),
  id,
  onBehalf,
});

/** The creator's campaign, as functions that act on one take it. */
export const campaignId = PatreonId.annotate({
  description:
    "The creator's campaign, from patreon::campaigns::list or patreon::memberships::list.",
});
