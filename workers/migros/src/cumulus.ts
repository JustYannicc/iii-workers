// Cumulus through the routes the shop's own account pages call (retentionapi), and a receipt's
// lines from account.migros.ch. Redeeming a voucher spends it, so there is no function for it.
import { DateTime, Duration, Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  listCoupons,
  listReceipts,
  listVouchers,
  NotFound,
  viewCumulus,
  viewReceipt,
} from "./contracts.ts";
import type { Coupon } from "./contracts.ts";
import { Id } from "./contracts/shapes.ts";
import { ask, send, noteOn } from "./migros/client.ts";
import { routes } from "./migros/routes.ts";
import { centimes, given, maybe } from "./migros/wire.ts";

const note = noteOn("cumulus");

const Profile = Schema.Struct({
  // Not among what the shop's pages read of it.
  cumulusCardOwner: maybe(Schema.String),
  cumulusNumber: Schema.String,
  periodToDatePointsBalance: Schema.Int,
});

export const viewCumulusLive = implement(viewCumulus, ({ account }) =>
  // The shop answers 404 to a customer without a card.
  ask(routes.cumulus(account), Profile, {
    id: "card",
    what: "Cumulus",
  }).pipe(
    Effect.map((profile) => ({
      ...given("holder", profile.cumulusCardOwner),
      number: profile.cumulusNumber,
      points: profile.periodToDatePointsBalance,
    }))
  )
);

const WireCoupon = Schema.Struct({
  activationDisabled: maybe(Schema.Boolean),
  description: maybe(Schema.String),
  discountAmount: maybe(Schema.Finite),
  discountType: Schema.String,
  ean: Id,
  expiryDate: maybe(Schema.String),
  minimumPurchase: maybe(Schema.Finite),
  name: Schema.String,
  status: Schema.String,
});

const COUPON_STATES = new Map<string, Coupon["state"]>([
  ["ACTIVE", "active"],
  ["PREVIEW", "preview"],
]);

/** What a coupon takes off, for each kind the shop's pages know. */
const DISCOUNTS = new Map<string, (amount: number) => string>([
  ["FIXED_AMOUNT", (amount) => `CHF ${amount.toFixed(2)}`],
  ["FIXED_CUMULUS_POINTS", (amount) => `${amount} points`],
  ["FREE_ITEM", () => "free item"],
  ["PERCENT_AMOUNT", (amount) => `${amount}%`],
  ["X_TIMES_CUMULUS_POINTS", (amount) => `${amount}x points`],
]);

/** What a coupon takes off; its name, which says it too, for a kind or an amount not given. */
const discountOf = ({
  discountAmount,
  discountType,
  name,
}: typeof WireCoupon.Type) => {
  const amount =
    discountType === "FREE_ITEM" ? 1 : (discountAmount ?? undefined);
  return amount === undefined
    ? name
    : (DISCOUNTS.get(discountType)?.(amount) ?? name);
};

const toCoupon = (wire: typeof WireCoupon.Type): Coupon => ({
  canActivate: wire.status === "AVAILABLE" && wire.activationDisabled !== true,
  ...given("description", wire.description),
  discount: discountOf(wire),
  ...given("expires", wire.expiryDate),
  id: wire.ean,
  // The shop may say zero for none.
  ...((wire.minimumPurchase ?? 0) > 0
    ? { minimumPurchase: centimes({ value: wire.minimumPurchase ?? 0 }) }
    : {}),
  name: wire.name,
  state: COUPON_STATES.get(wire.status) ?? "available",
});

const couponsOf = (account: string | undefined) =>
  ask(routes.coupons(account), Schema.Array(WireCoupon)).pipe(
    Effect.map((coupons) => coupons.map(toCoupon))
  );

export const listCouponsLive = implement(listCoupons, ({ account }) =>
  couponsOf(account).pipe(
    Effect.tap((coupons) => note({ coupons: coupons.length })),
    Effect.map((coupons) => ({ coupons }))
  )
);

const switchCoupon =
  (verb: "activate" | "deactivate") =>
  (input: { readonly account?: string | undefined; readonly coupon: string }) =>
    Effect.gen(function* switching() {
      yield* note({ coupon: input.coupon, verb });
      yield* send(routes.coupon(input.account, input.coupon, verb), {
        id: input.coupon,
        what: "coupon",
      });
      const coupons = yield* couponsOf(input.account);
      const coupon = coupons.find((each) => each.id === input.coupon);
      if (coupon === undefined) {
        return yield* new NotFound({ id: input.coupon, what: "coupon" });
      }
      return coupon;
    });

export const activateCouponOnceConfirmed = switchCoupon("activate");
export const deactivateCouponOnceConfirmed = switchCoupon("deactivate");

const WireVoucher = Schema.Struct({
  balance: Schema.Finite,
  expiry: maybe(Schema.String),
  id: Schema.Union([Id, Schema.Int]),
});

export const listVouchersLive = implement(listVouchers, ({ account }) =>
  ask(routes.vouchers(account), Schema.Array(WireVoucher)).pipe(
    Effect.map((vouchers) => ({
      vouchers: vouchers.map((voucher) => ({
        ...given("expires", voucher.expiry),
        id: String(voucher.id),
        value: Math.round(voucher.balance * 100),
      })),
    }))
  )
);

// The amount and the points are what the shop's pages read; the other names are a guess.
const WireReceipt = Schema.Struct({
  amount: Schema.Finite,
  cumulusPoints: Schema.Finite,
  date: Schema.String,
  storeName: Schema.String,
  transactionId: Id,
});

const toReceipt = (wire: typeof WireReceipt.Type) => ({
  date: wire.date,
  id: wire.transactionId,
  points: wire.cumulusPoints,
  store: wire.storeName,
  total: Math.round(wire.amount * 100),
});

const receiptsOf = (
  account: string | undefined,
  from: string | undefined,
  limit: number
) =>
  Effect.gen(function* receipts() {
    const start =
      from ??
      DateTime.formatIsoDateUtc(
        DateTime.subtractDuration(yield* DateTime.now, Duration.days(30))
      );
    return yield* ask(
      routes.receipts(account, {
        limit,
        startDate: start,
        supermarketOnly: false,
      }),
      Schema.Array(WireReceipt),
      { id: start, what: "receipt since" }
    ).pipe(
      // Its pages read a 404 as none.
      Effect.catchTag("NotFound", () => Effect.succeed([]))
    );
  });

export const listReceiptsLive = implement(
  listReceipts,
  ({ account, from, limit }) =>
    receiptsOf(account, from, limit ?? 20).pipe(
      Effect.tap((receipts) => note({ receipts: receipts.length })),
      Effect.map((receipts) => ({ receipts: receipts.map(toReceipt) }))
    )
);

const WireReceiptLine = Schema.Struct({
  amount: Schema.Finite,
  name: Schema.String,
  quantity: Schema.Finite,
});

export const viewReceiptLive = implement(viewReceipt, ({ account, receipt }) =>
  Effect.gen(function* readReceipt() {
    // The lines first: where they cannot be read, the list is not asked for nothing.
    const lines = yield* ask(
      routes.receiptLines(account, receipt),
      Schema.Array(WireReceiptLine),
      { id: receipt, what: "receipt" }
    );
    // The receipt's own fields come from the list.
    const recent = yield* receiptsOf(account, "2000-01-01", 100);
    const found = recent.find((each) => each.transactionId === receipt);
    if (found === undefined) {
      return yield* new NotFound({ id: receipt, what: "receipt" });
    }
    yield* note({ lines: lines.length, receipt });
    return {
      ...toReceipt(found),
      lines: lines.map((line) => ({
        name: line.name,
        quantity: line.quantity,
        total: Math.round(line.amount * 100),
      })),
    };
  })
);
