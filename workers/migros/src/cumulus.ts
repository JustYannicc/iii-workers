// Cumulus through the routes the shop's own account pages call (retentionapi), and a receipt's
// lines from account.migros.ch. Redeeming a voucher spends it, so there is no function for it.
import { DateTime, Duration, Effect, Predicate, Schema } from "effect";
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
import { Day, Id } from "./contracts/shapes.ts";
import {
  afterwards,
  ask,
  decode,
  isJson,
  kindOf,
  noteOn,
  send,
  write,
} from "./migros/client.ts";
import { routes } from "./migros/routes.ts";
import { centimes, given, maybe } from "./migros/wire.ts";

const note = noteOn("cumulus");

const Profile = Schema.Struct({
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
  // The real shop's is no number for some coupons; that must not hide the others.
  minimumPurchase: maybe(Schema.Json),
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

/** From what sum a coupon counts. The shop may say zero for none. */
const minimumOf = ({
  minimumPurchase,
}: typeof WireCoupon.Type): Pick<
  Coupon,
  "minimumPurchase" | "minimumPurchaseUnknown"
> => {
  const least = minimumPurchase ?? 0;
  if (!Predicate.isNumber(least)) {
    return { minimumPurchaseUnknown: true };
  }
  return least > 0 ? { minimumPurchase: centimes({ value: least }) } : {};
};

const toCoupon = (wire: typeof WireCoupon.Type): Coupon => ({
  canActivate: wire.status === "AVAILABLE" && wire.activationDisabled !== true,
  ...given("description", wire.description),
  discount: discountOf(wire),
  ...given("expires", wire.expiryDate),
  id: wire.ean,
  ...minimumOf(wire),
  name: wire.name,
  state: COUPON_STATES.get(wire.status) ?? "available",
});

const couponsOf = (account: string | undefined) =>
  ask(routes.coupons(account), Schema.Array(WireCoupon)).pipe(
    Effect.tap((coupons) => {
      const odd = coupons.flatMap(({ minimumPurchase }) =>
        Predicate.isNumber(minimumPurchase ?? 0)
          ? []
          : [kindOf(minimumPurchase ?? undefined)]
      );
      return odd.length === 0
        ? Effect.void
        : note({ minimum_purchase: [...new Set(odd)] });
    }),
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
      yield* write(
        routes.coupon(input.account, input.coupon, verb),
        "migros::cumulus::coupons",
        { id: input.coupon, what: "coupon" }
      );
      const coupons = yield* couponsOf(input.account).pipe(
        afterwards("migros::cumulus::coupons")
      );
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

// The real shop has the amount, the points and the store under these names, and neither a date nor
// an id as this worker guessed them: a receipt is told without what cannot be read.
const WireReceipt = Schema.Struct({
  amount: Schema.Finite,
  cumulusPoints: Schema.Finite,
  date: maybe(Schema.Json),
  storeName: Schema.String,
  transactionId: maybe(Schema.Json),
});

const isDay = Schema.is(Day);
const CLOCK =
  /^(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/u;
/** The receipt's day, with its time where the shop says one. */
const dateOf = ({ date }: typeof WireReceipt.Type) =>
  Predicate.isString(date) &&
  isDay(date.slice(0, 10)) &&
  CLOCK.test(date.slice(10))
    ? date
    : undefined;

const isId = Schema.is(Id);
/** The receipt's id, when it is one that can go into an address and no digit of it was lost. */
const idOf = ({ transactionId }: typeof WireReceipt.Type) => {
  if (Predicate.isNumber(transactionId)) {
    return Number.isSafeInteger(transactionId) && transactionId >= 0
      ? String(transactionId)
      : undefined;
  }
  return isId(transactionId) ? transactionId : undefined;
};

/** Words in the name of a field that can hold a receipt's day or its id. */
const DAY_OR_ID = new Set([
  ..."at barcode created date datetime day ean id key nr number".split(" "),
  ..."purchased reference time timestamp transaction uid uuid".split(" "),
]);
const wordsOf = (name: string) =>
  name
    .replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, " ")
    .toLowerCase()
    .split(/[^a-z]+/u);

/**
 * What the log says of receipts whose day or id cannot be read, so that the shop's own names for
 * them can be found: the kinds of what stands there, and of the first receipt's fields the names
 * that speak of a day or an id. The others are counted only, and no value is ever said.
 */
const unreadOf = (
  receipts: readonly (typeof WireReceipt.Type)[],
  body: Schema.Json
) => {
  const dates = receipts.filter((each) => dateOf(each) === undefined);
  const ids = receipts.filter((each) => idOf(each) === undefined);
  if (dates.length === 0 && ids.length === 0) {
    return;
  }
  const first: unknown = Array.isArray(body) ? body[0] : undefined;
  const names = Predicate.isObject(first) ? Object.keys(first) : [];
  const told = names.filter(
    (name) =>
      name.length <= 40 && wordsOf(name).some((word) => DAY_OR_ID.has(word))
  );
  return {
    receipt_dates: [...new Set(dates.map(({ date }) => kindOf(date)))],
    receipt_fields: told.toSorted(),
    receipt_ids: [
      ...new Set(ids.map(({ transactionId }) => kindOf(transactionId))),
    ],
    receipt_other_fields: names.length - told.length,
  };
};

const toReceipt = (wire: typeof WireReceipt.Type) => ({
  ...given("date", dateOf(wire)),
  ...given("id", idOf(wire)),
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
    const request = routes.receipts(account, {
      limit,
      startDate: start,
      supermarketOnly: false,
    });
    const body = yield* send(request, {
      id: start,
      what: "receipt since",
    }).pipe(
      // Its pages read a 404 as none.
      Effect.catchTag("NotFound", () => Effect.succeed([]))
    );
    const found = yield* decode(Schema.Array(WireReceipt), request)(body);
    const unread = unreadOf(found, isJson(body) ? body : null);
    if (unread !== undefined) {
      yield* note(unread);
    }
    return found;
  });

export const listReceiptsLive = implement(
  listReceipts,
  ({ account, from, limit = 20 }) =>
    receiptsOf(account, from, limit).pipe(
      Effect.tap((receipts) => note({ receipts: receipts.length })),
      Effect.map((receipts) => ({
        // The shop does not say how many there are: a full answer can have left some out.
        mayHaveMore: receipts.length >= limit,
        receipts: receipts.map(toReceipt),
      }))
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
    const found = recent.find((each) => idOf(each) === receipt);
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
