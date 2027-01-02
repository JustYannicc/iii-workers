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
  title: "Show your Cumulus card",
  ...readOnly,
  description:
    "Reads the account's Cumulus card: its number and the points collected this period.",
  error: Failure,
  id: "migros::cumulus::view",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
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
  minimumPurchaseUnknown: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "true when the shop names a minimum that cannot be read: say that there may be one.",
  }),
  name: Schema.String,
  state: Schema.Literals(["available", "active", "preview"]).annotate({
    description:
      "active is loaded onto the card; preview is announced and cannot be loaded yet.",
  }),
});
export type Coupon = typeof Coupon.Type;

export const listCoupons = defineFunction({
  title: "List your coupons",
  ...readOnly,
  description:
    "Lists the account's personal Cumulus coupons and which can be loaded onto the card.",
  error: Failure,
  id: "migros::cumulus::coupons",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ coupons: Schema.Array(Coupon) }),
});

export const activateCoupon = defineFunction({
  title: "Activate a coupon (not offered)",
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
  title: "Deactivate a coupon (not offered)",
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
  title: "List your vouchers",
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
  date: Schema.optionalKey(Schema.String).annotate({
    description:
      "Missing while it is not known what the shop calls it: say so, never guess a day.",
  }),
  id: Schema.optionalKey(Id).annotate({
    description:
      "For migros::cumulus::receipt; missing when the shop's answer has none that can be read.",
  }),
  points: Schema.Finite,
  store: Schema.String,
  total: Money,
});

export const listReceipts = defineFunction({
  title: "List receipts",
  ...readOnly,
  description:
    "Lists receipts of purchases with the Cumulus card, in stores and online: store, total and points, and the date where the shop's answer has one that can be read.",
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
  output: Schema.Struct({
    mayHaveMore: Schema.Boolean.annotate({
      description:
        "true when as many came as `limit` allows: others since `from` can be missing, so a sum of these is no total. Ask with a higher limit, or at 100, the most there is, say that it may not be all.",
    }),
    receipts: Schema.Array(Receipt),
  }),
});

export const viewReceipt = defineFunction({
  title: "Read a receipt",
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
