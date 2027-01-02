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
import { asked } from "person-approval/line";
import { Failure as WebFailure } from "web-sessions/contracts";

import { buyLine, returnLine } from "../purchase-lines.ts";
import {
  account,
  Asin,
  Failure,
  Marketplace,
  marketplace,
  Money,
  optional,
} from "./shapes.ts";

export { REASONS } from "../purchase-lines.ts";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  MaybeDone,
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

/** The input of buyBook, and the line the person reads. */
export const purchase = asked(
  Schema.Struct({
    account,
    asin: Asin,
    marketplace,
    pay: Payment,
    title: Schema.NonEmptyString.annotate({
      description: "The title exactly as audible::book::get gives it.",
    }),
  }),
  buyLine
);

export const buyBook = defineFunction({
  title: "Buy a book",
  approvalDescribe: describeId({ id: "audible::book::buy" }),
  description:
    "Buys an Audible title for the person with a credit or with the card on their account. Name the exact title and cost from audible::book::get. Spends their credit or money: it buys only after the person allowed this very call in approval-gate, once (NeedsPersonApproval otherwise, with its reason; nothing was bought), and nothing is bought if Audible's title or price differs (PriceChanged), or if it cannot be bought that way (CannotBuy: owned, no credits, not sold).",
  error: Schema.Union([Failure, PriceChanged, CannotBuy, NeedsPersonApproval]),
  id: "audible::book::buy",
  input: purchase.input,
  onBehalf: "spends",
  output: Schema.Struct({
    asin: Asin,
    marketplace: Marketplace,
    order_id: Schema.optionalKey(Schema.String),
    paid: Payment,
    title: Schema.String,
  }),
});

/** What the person approving a purchase reads; approval-gate calls it. It changes nothing. */
export const describeBuy = describeContract({
  ...buyBook,
  input: purchase.described,
});

const Reason = Schema.Literals([
  "not_as_expected",
  "narration",
  "accidental",
  "other",
]).annotate({ description: "Why, as Audible's return form asks." });
export type Reason = typeof Reason.Type;

/** Audible's own words for one purchase and its return, as its pages show them. */
const Shown = {
  paid: Schema.NonEmptyString.annotate({
    description:
      "What was paid, as Audible's purchase history says it (such as 1 Credit).",
  }),
  refund: Schema.Struct({
    amount: Schema.NonEmptyString.annotate({
      description:
        "What comes back, as Audible's return form says it, such as 1.",
    }),
    currency: Schema.NonEmptyString.annotate({
      description: "Its unit, as the form says it, such as Credit or EUR.",
    }),
  }).annotate({
    description: "What comes back, as Audible's return form shows it.",
  }),
  title: Schema.NonEmptyString.annotate({
    description: "The title as Audible's purchase history says it.",
  }),
};

/** The account a return acts for, by name: what the preview used, which the person approves. */
const Named = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)
).annotate({
  description:
    "The Audible app account name from audible::returns::preview. Its linked website can have a different name.",
});

/** The failures of a call that goes through Audible's website. */
const Web = Schema.Union([Failure, WebFailure]);

/** The marketplace whose website a call goes to: the one the worker serves on the web. */
const onTheWeb = optional(
  Marketplace,
  "The marketplace for the title or balance, us unless given. The app account needs a linked website account signed in there. Show the fix from NeedsPerson if either step is missing."
);

export const previewReturn = defineFunction({
  title: "Preview returning a book",
  description:
    "Reads what returning a book would give back, from Audible's website as the account, for the reason given: the title and what was paid from the purchase history, and the refund the return form shows. Opens the form and chooses the reason, which nobody else sees, and stops before the confirm click: nothing is returned. Then call audible::book::return with exactly these. Goes to the website of the marketplace given, us unless given. Fails with NeedsPerson when the account's web session needs its person, or was never signed in to that marketplace's website (why never_signed_in; show its fix), PageChanged when the purchase is not on the page or Audible's page changed.",
  error: Web,
  id: "audible::returns::preview",
  input: Schema.Struct({
    account,
    asin: Asin,
    marketplace: onTheWeb,
    reason: Reason,
  }),
  output: Schema.Struct({
    account: Named,
    asin: Asin,
    marketplace: Marketplace,
    reason: Reason,
    ...Shown,
  }),
  readOnly: true,
});

/** The input of returnBook, and the line the person reads. */
export const giveBack = asked(
  Schema.Struct({
    account: Named,
    asin: Asin,
    marketplace: onTheWeb,
    reason: Reason,
    ...Shown,
  }),
  returnLine
);

export const returnBook = defineFunction({
  title: "Return a book",
  approvalDescribe: describeId({ id: "audible::book::return" }),
  description:
    "Returns a book the person bought, for the credit or money it cost, on Audible's website: the book leaves their library, and Audible takes back a title bought with a credit within a year. Read audible::returns::preview first, with the reason, and pass its account, marketplace, title, paid, refund and reason exactly. It returns only after the person allowed this very call in approval-gate, once (NeedsPersonApproval otherwise; nothing was returned), and only while Audible's pages show exactly that purchase and refund right before the confirm click (NotAsAgreed otherwise: preview again and ask again). PageChanged: Audible's page did not look as expected before the confirm click, so nothing was returned. MaybeDone: the return was confirmed but did not finish as expected, or got no answer in time, and the book is still in the library or the library could not be read; check audible::library::get later, never ask again as if nothing happened. NeedsPerson: show its fix; never retry.",
  error: Schema.Union([Web, NeedsPersonApproval]),
  id: "audible::book::return",
  input: giveBack.input,
  onBehalf: "spends",
  output: Schema.Struct({
    amount_confirmed: Schema.Boolean.annotate({
      description:
        "Whether Audible's confirmation names the refund the person approved. False: tell the person what the confirmation says instead.",
    }),
    asin: Asin,
    confirmation: Schema.String.annotate({
      description:
        "What Audible's page said once the return went through; empty when its page could not be read and the library showed the book gone.",
    }),
    returned: Schema.Literal(true),
    title: Schema.String,
  }),
});

/** What the person approving a return reads; approval-gate calls it. It changes nothing. */
export const describeReturn = describeContract({
  ...returnBook,
  input: giveBack.described,
});

export const getCredits = defineFunction({
  title: "Show your credits",
  description:
    "Reads how many credits the person has to spend now, from Audible's website as the account (Audible's app API has no balance). Goes to the website of the marketplace given, us unless given. Fails with NeedsPerson when the account's web session needs its person, or was never signed in to that marketplace's website (why never_signed_in; show its fix).",
  error: Web,
  id: "audible::credits::get",
  input: Schema.Struct({ account, marketplace: onTheWeb }),
  output: Schema.Struct({
    credits: Schema.Int.annotate({ description: "Credits available now." }),
    marketplace: Marketplace.annotate({
      description: "The marketplace whose balance it is, such as us, de or uk.",
    }),
  }),
  readOnly: true,
});
