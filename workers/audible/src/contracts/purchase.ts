/* oxlint-disable max-classes-per-file, no-redeclare -- the two ways a purchase is refused are tagged classes callers import from one place; a schema and its type share a name. */
// Buying and returning. Each changes what the person paid for, so each runs only on the person's
// approval of exactly that call in approval-gate, used once (person-approval), and its arguments
// say what the person approves: the exact title and cost, or the purchase as Audible's page shows
// it. The handler refuses when Audible says anything else, so what was approved is what happens.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { Failure as WebFailure } from "web-sessions/contracts";

import { account, Asin, Failure, Money } from "./shapes.ts";

export { NeedsPersonApproval } from "person-approval/contract";
export {
  NeedsPerson,
  NotAsAgreed,
  PageChanged,
  UnknownSite,
} from "web-sessions/contracts";

/** The title or price the caller named is not what Audible sells now. Nothing was bought. */
export class PriceChanged extends Schema.TaggedError<PriceChanged>()(
  "PriceChanged",
  {
    asin: Schema.String,
    reason: Schema.String,
  }
) {
  override get message() {
    return `Nothing was bought: ${this.reason}. Read audible::book::get and ask again with what it says.`;
  }
}

/** Audible would not sell it this way: owned already, no credit left, not sold here. */
export class CannotBuy extends Schema.TaggedError<CannotBuy>()("CannotBuy", {
  asin: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `Nothing was bought: ${this.reason}`;
  }
}

export const Payment = Schema.Union([
  Schema.Struct({
    credits: Schema.Int.annotate({
      description: "Credits it costs, as audible::book::get says; usually 1.",
    }),
    with: Schema.Literal("credit"),
  }),
  Schema.Struct({
    price: Money.annotate({
      description:
        "The price as audible::book::get gives it (its lowest price).",
    }),
    with: Schema.Literal("card"),
  }),
]).annotate({
  description: "How it is paid and what it costs, as the person approves it.",
});

export const buyBook = defineFunction({
  approvalDescribe: describeId({ id: "audible::book::buy" }),
  description:
    "Buys an Audible title for the person with a credit or with the card on their account. Name the exact title and cost from audible::book::get. Spends their credit or money: it buys only after the person allowed this very call in approval-gate, once (NeedsPersonApproval otherwise, with its reason; nothing was bought), and nothing is bought if Audible's title or price differs (PriceChanged), or if it cannot be bought that way (CannotBuy: owned, no credits, not sold).",
  error: Schema.Union([Failure, PriceChanged, CannotBuy, NeedsPersonApproval]),
  id: "audible::book::buy",
  input: Schema.Struct({
    account,
    asin: Asin,
    pay: Payment,
    title: Schema.NonEmptyString.annotate({
      description: "The title exactly as audible::book::get gives it.",
    }),
  }),
  onBehalf: "spends",
  output: Schema.Struct({
    asin: Asin,
    order_id: Schema.optionalKey(Schema.String),
    paid: Payment,
    title: Schema.String,
  }),
});

/** What the person approving a purchase reads; approval-gate calls it. It changes nothing. */
export const describeBuy = describeContract(buyBook);

const Reason = Schema.Literals([
  "not_as_expected",
  "narration",
  "accidental",
  "other",
]).annotate({ description: "Why, as Audible's return form asks." });
export type Reason = typeof Reason.Type;

/** How Audible's return form words each reason. */
export const REASONS: Readonly<Record<Reason, string>> = {
  accidental: "Accidental purchase",
  narration: "Did not like the narration",
  not_as_expected: "Not what I expected",
  other: "Other",
};

const Digest = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u)
).annotate({
  description: "The preview's digest, as audible::returns::preview gave it.",
});

/** Audible's own words for one purchase, as its purchase history shows them. */
const Shown = {
  paid: Schema.NonEmptyString.annotate({
    description:
      "What was paid, as Audible's purchase history says it (such as 1 Credit), and so what comes back.",
  }),
  title: Schema.NonEmptyString.annotate({
    description: "The title as Audible's purchase history says it.",
  }),
};

/** The failures of a call that goes through Audible's website. */
const Web = Schema.Union([Failure, WebFailure]);

export const previewReturn = defineFunction({
  description:
    "Reads what returning a book would give back, from Audible's purchase history on its website, as the account: the title and what was paid, and the preview's digest, for the reason given. Changes nothing. Then call audible::book::return with exactly these (the same reason). Fails with NeedsPerson when the account's web session needs its person (show its fix), PageChanged when the purchase is not on the page or Audible's page changed, UnknownSite when the store is not served on the web.",
  error: Web,
  id: "audible::returns::preview",
  input: Schema.Struct({ account, asin: Asin, reason: Reason }),
  output: Schema.Struct({
    asin: Asin,
    preview: Digest,
    reason: Reason,
    ...Shown,
  }),
  readOnly: true,
});

export const returnBook = defineFunction({
  approvalDescribe: describeId({ id: "audible::book::return" }),
  description:
    "Returns a book the person bought, for the credit or money it cost, on Audible's website: the book leaves their library, and Audible takes back a title bought with a credit within a year. Read audible::returns::preview first, with the reason, and pass its title, paid, reason and preview exactly. It returns only after the person allowed this very call in approval-gate, once (NeedsPersonApproval otherwise; nothing was returned), and only while Audible's page still shows exactly that purchase (NotAsAgreed otherwise: preview again and ask again). PageChanged: Audible's page did not look as expected before the confirm click, so nothing was returned. UnexpectedAnswer: the return was confirmed but its answer could not be read, so it may have gone through; check audible::library::get. NeedsPerson: show its fix; never retry.",
  error: Schema.Union([Web, NeedsPersonApproval]),
  id: "audible::book::return",
  input: Schema.Struct({
    account,
    asin: Asin,
    preview: Digest,
    reason: Reason,
    ...Shown,
  }),
  onBehalf: "spends",
  output: Schema.Struct({
    amount_confirmed: Schema.Boolean.annotate({
      description:
        "Whether Audible's confirmation names the amount the person approved. False: tell the person what the confirmation says instead.",
    }),
    asin: Asin,
    confirmation: Schema.String.annotate({
      description: "What Audible's page said once the return went through.",
    }),
    returned: Schema.Literal(true),
    title: Schema.String,
  }),
});

/** What the person approving a return reads; approval-gate calls it. It changes nothing. */
export const describeReturn = describeContract(returnBook);

export const getCredits = defineFunction({
  description:
    "Reads how many credits the person has to spend now, from Audible's website as the account (Audible's app API has no balance). Fails with NeedsPerson when the account's web session needs its person (show its fix), UnknownSite when the store is not served on the web.",
  error: Web,
  id: "audible::credits::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    credits: Schema.Int.annotate({ description: "Credits available now." }),
    marketplace: Schema.String.annotate({
      description: "The store the account shops in, such as us, de or uk.",
    }),
  }),
  readOnly: true,
});
