/* oxlint-disable max-classes-per-file, no-redeclare -- the two ways a purchase is refused are tagged classes callers import from one place; a schema and its type share a name. */
// Buying and returning. A purchase spends the person's credit or money, so its input names the
// exact title and what it costs: that is what approval-gate shows the person, and the handler
// refuses when Audible's own answer differs from it, so what was approved is what happens.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, Asin, Failure, Money, Refusal } from "./shapes.ts";
import type { Plan } from "./shapes.ts";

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

/** No person has approved exactly this call. Nothing was done. */
export class NotApproved extends Schema.TaggedError<NotApproved>()(
  "NotApproved",
  {
    reason: Schema.String,
    words: Schema.String.annotate({
      description:
        "What would have happened, as a person would be asked to approve it.",
    }),
  }
) {
  override get message() {
    return `Nothing was done: ${this.reason} It was: ${this.words}`;
  }
}

export const Payment = Schema.Union([
  Schema.Struct({
    credits: Schema.Finite.annotate({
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
  description:
    "Buys an Audible title for the person with a credit or with the card on their account. Name the exact title and cost from audible::book::get. It buys only on the person's own recorded approval of exactly this title and cost, used once (NotApproved otherwise: the rules allowing it is not enough), and nothing is bought if Audible's title or price differs (PriceChanged), or if it cannot be bought that way (CannotBuy: owned, no credits, not sold).",
  error: Schema.Union([Failure, PriceChanged, CannotBuy, NotApproved]),
  // It spends the person's credit or money: the rules decide, and served under guard() a call
  // they would only hold is refused, never run.
  guard: {
    facts: ({ account: named }) => ({
      effect: "write",
      ...(named === undefined ? {} : { account: named }),
    }),
  },
  id: "audible::book::buy",
  input: Schema.Struct({
    account,
    asin: Asin,
    pay: Payment,
    title: Schema.NonEmptyString.annotate({
      description: "The title exactly as audible::book::get gives it.",
    }),
  }),
  output: Schema.Struct({
    asin: Asin,
    order_id: Schema.optionalKey(Schema.String),
    paid: Payment,
    title: Schema.String,
  }),
});

/** Why returns wait: Audible's apps offer them only through its web pages. */
export const RETURN_PLAN: Plan = {
  capability: "Returning a book for a credit or a refund",
  reason:
    "Audible's apps send a person to its website for returns, and the API they use has no return.",
  route:
    "the signed-in web session Connect holds for the account, driving Audible's own Return page (\"Signed-in web sessions\"); the function's input and output stay as they are.",
};

export const returnBook = Object.assign(
  defineFunction({
    description: `Returns a book the person bought, for a credit or a refund, when Audible still takes it back (audible::library::get says returnable). Not possible yet: ${RETURN_PLAN.reason} It fails with NotOffered, naming the route.`,
    error: Refusal,
    guard: {
      facts: ({ account: named }) => ({
        effect: "write",
        ...(named === undefined ? {} : { account: named }),
      }),
    },
    id: "audible::book::return",
    input: Schema.Struct({
      account,
      asin: Asin,
      reason: Schema.optionalKey(
        Schema.Literals([
          "not_as_expected",
          "narration",
          "accidental",
          "other",
        ]).annotate({
          description: "Why, as Audible's return page asks.",
        })
      ),
      title: Schema.NonEmptyString.annotate({
        description: "The title, for the person approving it.",
      }),
    }),
    output: Schema.Struct({
      asin: Asin,
      refunded: Schema.Union([
        Schema.Struct({ credits: Schema.Finite }),
        Schema.Struct({ price: Money }),
      ]),
    }),
  }),
  { plan: RETURN_PLAN }
);

export { NotOffered } from "./shapes.ts";
