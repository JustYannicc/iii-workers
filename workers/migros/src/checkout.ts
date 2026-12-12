// Checkout in two steps. prepare prices the cart in a slot and keeps the quote; place spends the
// money, and only for exactly what a person approved:
//
// 1. approval-gate's record of this very call must say a person allowed it, with this quote and
//    total (src/quotes.ts); anything else is refused;
// 2. the quote must be the one prepare offered, unchanged, unused and unexpired, and is used up
//    atomically (compare-and-set in iii's state worker) before anything is sent;
// 3. right before placing it prices the cart again and refuses with Changed when the lines, the
//    slot, the address, the saved payment method or the total differ from the quote;
// 4. the shop is told the total too, so it refuses if its own price moved in between.
import { createHash } from "node:crypto";

import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { cartId } from "./cart.ts";
import {
  Changed,
  NeedsPerson,
  placeOrder,
  prepareCheckout,
  ShopRefused,
} from "./contracts.ts";
import type { Quote } from "./contracts.ts";
import {
  ask,
  codeOf,
  decode,
  exchange,
  noteOn,
  reasonOf,
} from "./migros/client.ts";
import { routes } from "./migros/routes.ts";
import {
  booked,
  centimes,
  CheckoutSummary,
  PlacedAnswer,
  paymentKind,
  stateOf,
  toAddress,
  toLine,
  toSlot,
} from "./migros/wire.ts";
import { offer, spend } from "./quotes.ts";

const note = noteOn("checkout");

/** Tells one saved payment method from another without keeping anything about it. */
const fingerprint = (method: { readonly type: string; readonly id?: string }) =>
  createHash("sha256")
    .update(`${method.type}\n${method.id ?? ""}`)
    .digest("hex")
    .slice(0, 16);

/** The cart priced in one slot, as a quote without its id. */
const price = (
  account: string | undefined,
  slot: string,
  address: string | undefined
) =>
  Effect.gen(function* pricing() {
    const cart = { id: yield* cartId(account) };
    const request = routes.summary(account, {
      addressId: address,
      shoppingListId: cart.id,
      slotId: slot,
    });
    const summary = yield* ask(request, CheckoutSummary);
    const booking = toSlot(summary.slot);
    return {
      available: booking.available,
      cart: cart.id,
      payment: fingerprint(summary.paymentMethod),
      quote: {
        ...(summary.address === undefined
          ? {}
          : {
              address: {
                id: summary.address.addressId,
                label: toAddress(summary.address).label,
              },
            }),
        fees: centimes(summary.fees),
        kind: booking.kind,
        lines: summary.lines.map(toLine),
        payment: paymentKind(summary.paymentMethod.type),
        products: centimes(summary.subtotal),
        slot: booked(booking),
        total: centimes(summary.total),
      },
    };
  });

export const prepareCheckoutLive = implement(
  prepareCheckout,
  ({ account, address, slot }) =>
    Effect.gen(function* preparing() {
      const priced = yield* price(account, slot, address);
      if (!priced.available) {
        return yield* new ShopRefused({
          reason: `slot ${slot} is not free`,
          status: 409,
        });
      }
      const { expires, quote: id } = yield* offer({
        account,
        function: placeOrder.id,
        kept: { cart: priced.cart, payment: priced.payment },
        shown: priced.quote,
        total: priced.quote.total,
      });
      const quote = { ...priced.quote, quote: id };
      yield* note({
        lines: quote.lines.length,
        quote: quote.quote,
        total: quote.total,
      });
      return { ...quote, expires };
    })
);

/** A quote's lines, as what was bought, how many and for how much. */
const linesOf = (quote: Omit<Quote, "quote">) =>
  JSON.stringify(
    quote.lines.map((line) => [line.product, line.quantity, line.total])
  );

/** What a placing was approved for: the quote, the cart's id and the payment fingerprint. */
interface Approved {
  readonly account?: string | undefined;
  readonly cart: string;
  readonly payment: string;
  readonly quote: Quote;
}

/** What differs between the approved quote and the cart priced now. */
const differences = (
  approved: Approved,
  now: {
    readonly cart: string;
    readonly payment: string;
    readonly available: boolean;
    readonly quote: Omit<Quote, "quote">;
  }
) => {
  const what: Changed["what"][number][] = [];
  if (
    linesOf(approved.quote) !== linesOf(now.quote) ||
    approved.cart !== now.cart
  ) {
    what.push("cart");
  }
  if (
    !now.available ||
    approved.quote.kind !== now.quote.kind ||
    JSON.stringify(approved.quote.slot) !== JSON.stringify(now.quote.slot)
  ) {
    what.push("slot");
  }
  if (approved.quote.address?.id !== now.quote.address?.id) {
    what.push("address");
  }
  if (
    approved.payment !== now.payment ||
    approved.quote.payment !== now.quote.payment
  ) {
    what.push("payment");
  }
  if (
    approved.quote.total !== now.quote.total ||
    approved.quote.fees !== now.quote.fees
  ) {
    what.push("total");
  }
  return what;
};

const placing = (kept: Approved) =>
  Effect.gen(function* sendOrder() {
    const request = routes.place(kept.account, {
      addressId: kept.quote.address?.id,
      expectedTotal: kept.quote.total / 100,
      shoppingListId: kept.cart,
      slotId: kept.quote.slot.id,
    });
    const answer = yield* exchange(request);
    yield* note({ status: answer.status });
    if (answer.status === 402) {
      return yield* new NeedsPerson({
        fix: "Confirm the payment where the shop asks (the bank's or TWINT's app); migros::order::list shows the order once it is placed.",
        why: "payment_confirmation",
      });
    }
    if (answer.status === 409) {
      return yield* new Changed({
        detail: reasonOf(answer.body),
        what: [codeOf(answer.body) === "SLOT_UNAVAILABLE" ? "slot" : "total"],
      });
    }
    if (answer.status < 200 || answer.status >= 300) {
      return yield* new ShopRefused({
        reason: reasonOf(answer.body),
        status: answer.status,
      });
    }
    const placed = yield* decode(PlacedAnswer, request)(answer.body);
    return {
      order: placed.orderId,
      state: stateOf(placed.status),
      total: centimes(placed.total),
    };
  });

/** What each field of a quote is, when it differs from what was offered. */
const PARTS: Readonly<Record<keyof Quote, Changed["what"][number]>> = {
  address: "address",
  fees: "total",
  kind: "slot",
  lines: "cart",
  payment: "payment",
  products: "total",
  quote: "cart",
  slot: "slot",
  total: "total",
};

export const placeOrderLive = implement(placeOrder, (input) =>
  Effect.gen(function* place() {
    // What is about to be spent goes on the wide event first, so a refused spend still says what
    // was refused; only the logger runs before the person's approval.
    const log = yield* EvlogLogger;
    log.set({ checkout: { quote: input.quote, total: input.total } });
    const { account, ...quote } = input;
    const found = yield* spend(placeOrder.id, input, quote, PARTS);
    const kept: Approved = {
      account,
      cart: found.kept.cart ?? "",
      payment: found.kept.payment ?? "",
      quote,
    };
    // The quote stays, marked used, until the watch's sweep removes it after its expiry.
    const now = yield* price(
      kept.account,
      kept.quote.slot.id,
      kept.quote.address?.id
    );
    const changed = differences(kept, now);
    if (changed.length > 0) {
      yield* note({ changed });
      return yield* new Changed({
        detail: `quoted ${kept.quote.total} centimes, now ${now.quote.total}`,
        what: changed,
      });
    }
    const placed = yield* placing(kept);
    yield* note({ order: placed.order, state: placed.state });
    return placed;
  })
);
