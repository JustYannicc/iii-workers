// The lines a person approves for what they pay for or give back: the title in quotes, cut where it
// is long, and always what it costs or what comes back.
import {
  approvalLine,
  count,
  cut,
  exact,
  line,
  own,
} from "person-approval/line";

import type { Marketplace, Money } from "./contracts/shapes.ts";

/** How Audible's return form words each reason. */
export const REASONS = {
  accidental: "Accidental purchase",
  narration: "Did not like the narration",
  not_as_expected: "Not what I expected",
  other: "Other",
} as const;

type Pay =
  | { readonly credits: number; readonly with: "credit" }
  | { readonly price: typeof Money.Type; readonly with: "card" };

/** An amount with its cents, or as it was given where that says more. */
const amountOf = ({ amount, currency }: typeof Money.Type) => {
  const cents = amount.toFixed(2);
  return exact(`${Number(cents) === amount ? cents : amount} ${currency}`);
};

const costOf = (pay: Pay) =>
  pay.with === "credit"
    ? count(pay.credits, "credit")
    : line`${amountOf(pay.price)} on the card on the account`;

/** Its ASIN stands beside the title: two volumes can share all of a title the line has room for. */
export const buyLine = (input: {
  readonly account?: string | undefined;
  readonly asin: string;
  readonly marketplace?: typeof Marketplace.Type | undefined;
  readonly pay: Pay;
  readonly title: string;
}) =>
  approvalLine(
    line`Buy ${cut(input.title)} (${exact(input.asin)}) on Audible (${own(input.marketplace ?? "us")}) for ${costOf(input.pay)}`,
    { account: input.account }
  );

/** The same holds for a return. */
export const returnLine = (input: {
  readonly account: string;
  readonly asin: string;
  readonly marketplace?: typeof Marketplace.Type | undefined;
  readonly paid: string;
  readonly reason: keyof typeof REASONS;
  readonly refund: { readonly amount: string; readonly currency: string };
  readonly title: string;
}) =>
  approvalLine(
    line`Return ${cut(input.title)} (${exact(input.asin)}) to Audible (${own(input.marketplace ?? "us")}): it leaves the library, and ${exact(`${input.refund.amount} ${input.refund.currency}`)} comes back (paid: ${exact(input.paid)}; reason: ${own(REASONS[input.reason])})`,
    { account: input.account }
  );
