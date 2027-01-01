/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; the failures live beside the contracts that raise them. */
// The shapes every area shares: the account, money, a product, a slot, an address, and what any
// function can fail with. Money is always whole centimes (CHF 2.95 is 295), so a total compares
// exactly. Fields Migros sends that are not named here are dropped, payment details among them.
import { Schema } from "effect";
import { Why } from "web-sessions/contracts";

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

export const account = optional(
  Schema.NonEmptyString,
  "The connected Migros account's name; the default account without it."
);

/**
 * The account a spend acts as, always named: the person approves which account pays, so a spend
 * never falls back to the default account.
 */
export const spendingAccount = Schema.NonEmptyString.annotate({
  description:
    "The connected Migros account's name; required, so the person approves which account pays.",
});

/**
 * The currency of every amount: CHF. A spend takes it back as its preview gave it, so the person
 * approves it with the total.
 */
export const CHF = "CHF" as const;

export const Currency = Schema.Literal(CHF).annotate({
  description: "Always CHF; pass it on as the preview gave it.",
});
export type Currency = typeof Currency.Type;

/** An id Migros hands out. Only letters, digits, - and _, so none can change the path it is put in. */
export const Id = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u)
);

/** Swiss francs in centimes: CHF 2.95 is 295. */
export const Money = Schema.Int.annotate({
  description: "Swiss francs in centimes: CHF 2.95 is 295.",
});

export const Quantity = Schema.Int.check(
  Schema.isBetween({ maximum: 99, minimum: 1 })
).annotate({ description: "How many, 1 to 99." });

/** How many of a product the shop says there are: the person can have put in more than 99. */
export const Counted = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1)
).annotate({ description: "How many, 1 or more." });

export const Offer = Schema.Struct({
  label: Schema.String.annotate({
    description: "The offer as the shop words it, such as 20% or 3 for 2.",
  }),
  price: Schema.optionalKey(Money),
});
export type Offer = typeof Offer.Type;

export const Product = Schema.Struct({
  available: Schema.Boolean.annotate({
    description:
      "Whether it is sold in the online shop. No stock check: it can still be sold out.",
  }),
  brand: Schema.optionalKey(Schema.String),
  id: Id,
  name: Schema.String,
  offer: Schema.optionalKey(Offer),
  onlineOnly: Schema.Boolean.annotate({
    description: "Sold only online (partner products), never in a store.",
  }),
  price: Money,
  size: Schema.optionalKey(
    Schema.String.annotate({ description: "Such as 500 g or 6 x 1.5 l." })
  ),
  unitPrice: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Such as 1.18/100g. On an offer it is the offer's, while price is the usual one.",
    })
  ),
});
export type Product = typeof Product.Type;

export const Address = Schema.Struct({
  default: Schema.Boolean.annotate({
    description: "The one deliveries go to when a call names none.",
  }),
  id: Id,
  label: Schema.String.annotate({ description: "Street, postcode and town." }),
  zip: Schema.String.annotate({ description: "Its postcode." }),
});
export type Address = typeof Address.Type;

/** A day that exists: 2026-02-30 would fail only once it is counted from. */
export const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter((day: string) => {
    const at = Date.parse(`${day}T00:00:00Z`);
    return (
      (!Number.isNaN(at) && new Date(at).toISOString().startsWith(day)) ||
      "no such day"
    );
  })
);

/** A Swiss postcode. */
export const Zip = Schema.String.check(Schema.isPattern(/^\d{4}$/u));

/** Slots are asked for at one place: never an address with a postcode it would be ignored for. */
export const onePlace = Schema.makeFilter(
  ({ address, zip }: { readonly address?: string; readonly zip?: string }) =>
    address === undefined ||
    zip === undefined ||
    "give an address or a zip, not both"
);

/** The shop's own key of a slot. It goes in no path. */
export const SlotId = Schema.NonEmptyString;

/** A time as the shop writes it: Swiss, and without a zone. */
export const SwissTime = Schema.String.annotate({
  description: "Swiss local time, without a zone, such as 2026-12-28T08:00:00.",
});

export const Slot = Schema.Struct({
  end: SwissTime,
  fee: Schema.optionalKey(
    Money.annotate({
      description:
        "What the shop names for this slot, in centimes; its pages also call it a surcharge, so an order's delivery can cost more. Missing when it names none, as without an account: that does not mean free.",
    })
  ),
  id: SlotId.annotate({
    description: "What migros::checkout::prepare takes.",
  }),
  start: SwissTime,
});
export type Slot = typeof Slot.Type;

export const Line = Schema.Struct({
  name: Schema.String,
  product: Id,
  quantity: Quantity,
  total: Money,
});
export type Line = typeof Line.Type;

// What any function that reaches the shop can fail with.

/** The account is reached through a route that is not running here yet. */
export class NeedsAnotherRoute extends Schema.TaggedError<NeedsAnotherRoute>()(
  "NeedsAnotherRoute",
  { capability: Schema.String, route: Schema.String }
) {
  override get message() {
    return `${this.capability} needs another route, not running here yet: ${this.route}`;
  }
}

/** Only the person can get past this: a second factor, a captcha, a payment to confirm. */
export class NeedsPerson extends Schema.TaggedError<NeedsPerson>()(
  "NeedsPerson",
  {
    fix: Schema.String,
    why: Why,
  }
) {
  override get message() {
    return `Migros needs the person (${this.why}): ${this.fix}`;
  }
}

/** The shop asked us to slow down. Nothing was retried. */
export class RateLimited extends Schema.TaggedError<RateLimited>()(
  "RateLimited",
  { retryAfterSeconds: Schema.Int }
) {
  override get message() {
    return `Migros asked to slow down; try again in ${this.retryAfterSeconds} s.`;
  }
}

/** The shop said no, with its reason. A write that failed this way changed nothing. */
export class ShopRefused extends Schema.TaggedError<ShopRefused>()(
  "ShopRefused",
  { reason: Schema.String, status: Schema.Int }
) {
  override get message() {
    return `Migros refused (${this.status}): ${this.reason}`;
  }
}

/** Only the read to make next goes on the wire, never the lost answer or request. */
export class WriteUnknown extends Schema.TaggedError<WriteUnknown>()(
  "WriteUnknown",
  {
    check: Schema.Literals([
      "migros::order::list",
      "migros::cart::view",
      "migros::cumulus::coupons",
    ]).annotate({
      description:
        "The change may have happened. Check here first and do not send it again.",
    }),
  }
) {
  override get message() {
    return `It is not known whether the change reached Migros. Check ${this.check} first. Do not send it again.`;
  }
}

/** The shop answered in a shape this worker does not know. */
export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()(
  "UnexpectedAnswer",
  { reason: Schema.String, route: Schema.String }
) {
  override get message() {
    return `Migros answered ${this.route} in a shape this worker does not know: ${this.reason}`;
  }
}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  id: Schema.String,
  what: Schema.String,
}) {
  override get message() {
    return `No ${this.what} ${this.id} on this account.`;
  }
}

export const Failure = Schema.Union([
  NeedsAnotherRoute,
  NeedsPerson,
  RateLimited,
  ShopRefused,
  UnexpectedAnswer,
  NotFound,
]);
export type Failure = typeof Failure.Type;

/**
 * Why a write refuses: no request this worker sends has been seen answered by the real shop yet.
 * Each write keeps its code, built and tested against the stand-in; it runs once its route is
 * confirmed with the owner's signed-in session (README, "Confirming a route").
 */
export const UNCONFIRMED =
  "the request has not been confirmed against the shop: nobody has seen the real shop answer it yet";

/** A write this worker does not offer yet, and why. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${this.capability} is not offered yet: ${this.reason}.`;
  }
}

/** Only writes can lose confirmation of a change. */
export const WriteFailure = Schema.Union([Failure, NotOffered, WriteUnknown]);

/** A write's description, saying first that it refuses until its route is confirmed. */
export const unconfirmed = (description: string) =>
  `Refuses for now with NotOffered: ${UNCONFIRMED} (README, "Confirming a route"). Once confirmed: ${description}`;

export const readOnly = { readOnly: true } as const;

/** The guard's facts for a function that changes something in the shop. */
export const writes = {
  guard: {
    facts: ({ account: name }: { readonly account?: string }) => ({
      ...(name === undefined ? {} : { account: name }),
      effect: "write" as const,
    }),
  },
};
