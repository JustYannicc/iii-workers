// What a person does in the shop that no route does for an agent. Each has a function anyway, so
// an agent that reaches for it learns why and where the person does it; it always fails with
// NotPossible, says so in its contract (`refuses`) and is served by person-approval's `refusing`.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import { account, writes } from "./shapes.ts";

export class NotPossible extends Schema.TaggedError<NotPossible>()(
  "NotPossible",
  { capability: Schema.String, reason: Schema.String }
) {
  override get message() {
    return `${this.capability} cannot be done for an agent: ${this.reason}`;
  }
}

export const PAYMENT = {
  capability: "Payment methods",
  reason:
    "payment details never pass through a function. Checkout uses the payment method saved in the shop; the person adds or changes one in the shop's own account pages (Account, Payment methods).",
};

export const SIGN_IN = {
  capability: "Signing in, the password and the second factor",
  reason:
    "they hand over the account itself. The person connects the account once on Connect's page in iii, and changes the password or second factor on Migros's own account pages.",
};

export const VOUCHER = {
  capability: "Redeeming a Cumulus voucher",
  reason:
    "a voucher is money, and the shop takes it only in its own checkout pages, where the person picks which voucher to spend. Checkout here does not take one; migros::cumulus::vouchers lists them.",
};

export const redeemVoucher = defineFunction({
  title: "Redeem a voucher (not offered)",
  ...writes,
  approvalDescribe: describeId({ id: "migros::cumulus::redeem" }),
  description: `Spends a Cumulus voucher on an order. Always fails with NotPossible: ${VOUCHER.reason}`,
  error: Schema.Union([NotPossible, NeedsPersonApproval]),
  id: "migros::cumulus::redeem",
  input: takesOnly(Schema.Struct({ account, voucher: Schema.NonEmptyString })),
  onBehalf: "spends",
  output: Schema.Struct({ done: Schema.Boolean }),
  refuses:
    "Redeeming a voucher is not possible here: the shop takes one only in its own checkout pages",
});

export const describeRedeemVoucher = describeContract(redeemVoucher);

export const paymentMethods = defineFunction({
  title: "Change how you pay (not offered)",
  ...writes,
  onBehalf: "nobody_else",
  description: `Shows or changes the account's payment methods. Always fails with NotPossible: ${PAYMENT.reason}`,
  error: NotPossible,
  id: "migros::account::payment",
  input: takesOnly(Schema.Struct({ account })),
  output: Schema.Struct({ done: Schema.Boolean }),
  refuses:
    "Payment methods are not possible here: payment details never pass through a function",
});

export const signIn = defineFunction({
  title: "Sign in to Migros (not offered)",
  ...writes,
  onBehalf: "nobody_else",
  description: `Signs in to Migros, or changes the password or second factor. Always fails with NotPossible: ${SIGN_IN.reason}`,
  error: NotPossible,
  id: "migros::account::sign-in",
  input: takesOnly(Schema.Struct({ account })),
  output: Schema.Struct({ done: Schema.Boolean }),
  refuses: "Signing in is not possible here: it hands over the account itself",
});
