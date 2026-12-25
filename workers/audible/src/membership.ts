// The account's membership in one marketplace: its plan, its status, and when the next credit
// and bill come, from Audible's account information.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { getAccount } from "./contracts.ts";
import type { Money } from "./contracts.ts";
import { at, note, service } from "./service.ts";
import type { Marketplace } from "./service.ts";

const RawBill = Schema.Struct({
  base: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  currency_code: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const RawAccount = Schema.Struct({
  account: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        plan_summary: Schema.optionalKey(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                plan_display_name: Schema.optionalKey(
                  Schema.NullOr(Schema.String)
                ),
                plan_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
              })
            )
          )
        ),
        subscription_details: Schema.optionalKey(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                name: Schema.optionalKey(Schema.NullOr(Schema.String)),
                next_bill_amount: Schema.optionalKey(Schema.NullOr(RawBill)),
                next_bill_date: Schema.optionalKey(
                  Schema.NullOr(Schema.String)
                ),
                next_credit_date: Schema.optionalKey(
                  Schema.NullOr(Schema.String)
                ),
                plan_display_name: Schema.optionalKey(
                  Schema.NullOr(Schema.String)
                ),
                status: Schema.optionalKey(Schema.NullOr(Schema.String)),
              })
            )
          )
        ),
      })
    )
  ),
});

const present = (text: string | null | undefined): text is string =>
  typeof text === "string" && text !== "";

type RawAccountInfo = typeof RawAccount.Type;

/** What the next bill costs, when the answer says. */
const billOf = (
  subscription:
    | NonNullable<
        NonNullable<RawAccountInfo["account"]>["subscription_details"]
      >[number]
    | undefined
): Money | undefined => {
  const bill = subscription?.next_bill_amount;
  return typeof bill?.base === "number" && present(bill.currency_code)
    ? { amount: bill.base, currency: bill.currency_code }
    : undefined;
};

/** The plan's name: the subscription's own, else the plan summary's. */
const planName = (answer: RawAccountInfo) => {
  const subscription = answer.account?.subscription_details?.[0];
  const plan = answer.account?.plan_summary?.[0];
  return (
    subscription?.plan_display_name ??
    subscription?.name ??
    plan?.plan_display_name ??
    plan?.plan_name
  );
};

/** The person's plan as the account answer describes it; null when they have none. */
const membershipOf = (answer: RawAccountInfo) => {
  const subscription = answer.account?.subscription_details?.[0];
  const price = billOf(subscription);
  const name = planName(answer);
  if (name === undefined || name === null) {
    return null;
  }
  const nextBill = subscription?.next_bill_date;
  const nextCredit = subscription?.next_credit_date;
  return {
    plan: name,
    status: subscription?.status ?? "Active",
    ...(present(nextBill) ? { next_bill_at: nextBill } : {}),
    ...(present(nextCredit) ? { next_credit_at: nextCredit } : {}),
    ...(price ? { price } : {}),
  };
};

/** The person's plan in one marketplace; null when they have none there. */
export const membershipIn = (
  account: string | undefined,
  marketplace: Marketplace | undefined
) =>
  service
    .send({
      account,
      method: "GET",
      path: "/1.0/account/information",
      // Without source=Credit the subscription is left out of the answer.
      query: {
        response_groups: "plan_summary,subscription_details,customer_benefits",
        source: "Credit",
      },
      ...at(marketplace),
    })
    .pipe(service.as(RawAccount), Effect.map(membershipOf));

export const getAccountLive = implement(
  getAccount,
  ({ account, marketplace }) =>
    Effect.gen(function* reading() {
      const membership = yield* membershipIn(account, marketplace);
      yield* note({ member: membership !== null });
      return { marketplace: marketplace ?? ("us" as const), membership };
    })
);
