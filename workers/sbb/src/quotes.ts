// Quotes of what a purchase or refund commits to, kept in iii's state worker by person-approval's
// quote store: offered by a function that changes nothing, spent once by the function that acts,
// and only after the person approved exactly that call.
import { Effect } from "effect";
import { quotes } from "person-approval";

import { settings } from "./settings.ts";

const store = quotes({
  minutes: settings.get.pipe(Effect.map(({ quote_minutes }) => quote_minutes)),
  scope: "sbb",
});

/** An amount in CHF as the store keeps totals, in centimes. */
export const centimes = (money: { readonly amount: number }): number =>
  Math.round(money.amount * 100);

export const { offer, spend, sweep } = store;
