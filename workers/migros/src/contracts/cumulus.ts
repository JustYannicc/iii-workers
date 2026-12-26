/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Cumulus, Migros's loyalty programme: points, coupons to load onto the card, vouchers, and the
// receipts of what was bought in stores and online.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import {
  account,
  Failure,
  Id,
  Money,
  optional,
  readOnly,
  writes,
  NotOffered,
  UNCONFIRMED,
  unconfirmed,
} from "./shapes.ts";

export const viewCumulus = defineFunction({
  ...readOnly,
  description:
    "Reads the account's Cumulus card: its number, holder and the points collected this period.",
  error: Failure,
  id: "migros::cumulus::view",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    holder: Schema.optionalKey(Schema.String),
    number: Schema.String,
    points: Schema.Int,
  }),
});

export const Coupon = Schema.Struct({
  canActivate: Schema.Boolean,
  description: Schema.optionalKey(Schema.String),
  discount: Schema.String.annotate({
    description: "Such as 20%, CHF 5.00, 10x points, 500 points or free item.",
  }),
  expires: Schema.optionalKey(Schema.String),
  id: Id,
  minimumPurchase: Schema.optionalKey(Money),
  name: Schema.String,
  state: Schema.Literals(["available", "active", "preview"]).annotate({
    description:
      "active is loaded onto the card; preview is announced and cannot be loaded yet.",
  }),
});
export type Coupon = typeof Coupon.Type;

export const listCoupons = defineFunction({
  ...readOnly,
  description:
    "Lists the account's personal Cumulus coupons and which can be loaded onto the card.",
  error: Failure,
  id: "migros::cumulus::coupons",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ coupons: Schema.Array(Coupon) }),
});

export const activateCoupon = defineFunction({
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed(
    "Loads a coupon onto the Cumulus card, so the next purchase online or in a store gets it."
  ),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::cumulus::activate",
  refuses: UNCONFIRMED,
  input: takesOnly(Schema.Struct({ account, coupon: Id })),
  output: Coupon,
});

export const deactivateCoupon = defineFunction({
  onBehalf: "nobody_else",
  ...writes,
  description: unconfirmed("Takes a loaded coupon off the Cumulus card again."),
  error: Schema.Union([Failure, NotOffered]),
  id: "migros::cumulus::deactivate",
  refuses: UNCONFIRMED,
  input: takesOnly(Schema.Struct({ account, coupon: Id })),
  output: Coupon,
});

export const listVouchers = defineFunction({
  ...readOnly,
  description:
    "Lists the account's Cumulus vouchers (bons) and their value. Redeeming one is left to the person at checkout.",
  error: Failure,
  id: "migros::cumulus::vouchers",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    vouchers: Schema.Array(
      Schema.Struct({
        expires: Schema.optionalKey(Schema.String),
        id: Id,
        value: Money,
      })
    ),
  }),
});

export const Receipt = Schema.Struct({
  date: Schema.String,
  id: Id,
  points: Schema.Finite,
  store: Schema.String,
  total: Money,
});

export const listReceipts = defineFunction({
  ...readOnly,
  description:
    "Lists receipts of purchases with the Cumulus card, in stores and online: date, store, total and points.",
  error: Failure,
  id: "migros::cumulus::receipts",
  input: Schema.Struct({
    account,
    from: optional(
      Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
      "First day, YYYY-MM-DD; 30 days ago unless given."
    ),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })),
      "Most receipts; 20 unless given."
    ),
  }),
  output: Schema.Struct({ receipts: Schema.Array(Receipt) }),
});

export const viewReceipt = defineFunction({
  ...readOnly,
  description:
    "Reads one receipt's lines: what was bought, how many, at what price.",
  error: Failure,
  id: "migros::cumulus::receipt",
  input: Schema.Struct({ account, receipt: Id }),
  output: Schema.Struct({
    ...Receipt.fields,
    lines: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        quantity: Schema.Finite.annotate({
          description: "Pieces, or kilograms for goods sold by weight.",
        }),
        total: Money,
      })
    ),
  }),
});
