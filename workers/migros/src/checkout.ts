// Checkout in two steps. prepare prices the cart in a slot and keeps the quote; place spends the
// money, and only for exactly what a person approved. Until its route is confirmed against the
// shop, place refuses (src/functions.ts) and its code waits here as placeOrderOnceConfirmed; once
// served:
//
// 1. approval-gate's record of this very call must say a person allowed it, with this quote and
//    total (src/quotes.ts); anything else is refused;
// 2. the quote must be the one prepare offered, unchanged, unused and unexpired, and is used up
//    atomically (compare-and-set in iii's state worker) before anything is sent;
// 3. right before placing it prices the cart again and refuses with Changed when the lines, the
//    slot, the address, the saved payment method or the total differ from the quote;
// 4. the order goes to the shop as the request the person approved (src/migros/approved.ts): its
//    total, currency, slot and address bound to the quote they approved, so web-sessions refuses
//    any other body, and the shop, told the total, refuses if its own price moved in between.
import { createHash } from "node:crypto";

import { Effect } from "effect";
import { implement } from "iii-effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";
import type { ApprovedJson } from "web-sessions/site";

import { cartId } from "./cart.ts";
import {
  CHF,
  Changed,
  NeedsPerson,
  placeOrder,
  prepareCheckout,
  ShopRefused,
} from "./contracts.ts";
import type { Quote } from "./contracts.ts";
import { approvedRequest, sendApproved } from "./migros/approved.ts";
import { ask, codeOf, decode, noteOn, reasonOf } from "./migros/client.ts";
import { routes, spends } from "./migros/routes.ts";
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
import { offer } from "./quotes.ts";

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
        currency: CHF,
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
  readonly account: string;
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

/**
 * The order, with what the person approved bound: the total and currency, the slot, and the
 * address when it is delivered. The body's form is this worker's guess (README, "Routes to
 * confirm").
 */
const orderRequest = (kept: Approved): ApprovedJson => {
  const { address, currency, slot, total } = kept.quote;
  return approvedRequest(spends.place(), {
    account: kept.account,
    bound:
      address === undefined
        ? { slotId: slot.id }
        : { addressId: address.id, slotId: slot.id },
    currency,
    total,
    unbound: { shoppingListId: kept.cart },
  });
};

const placing = (kept: Approved, proof: PersonApproved<ApprovalSpec>) =>
  Effect.gen(function* sendOrder() {
    const request = orderRequest(kept);
    const answer = yield* sendApproved(proof, request);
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
const PLACE_PARTS: Readonly<Record<keyof Quote, Changed["what"][number]>> = {
  address: "address",
  currency: "total",
  fees: "total",
  kind: "slot",
  lines: "cart",
  payment: "payment",
  products: "total",
  quote: "cart",
  slot: "slot",
  total: "total",
};

/** The quote a placing spends, as quotes.spend compares it: the call's arguments but the account. */
const placeQuote = (input: typeof placeOrder.input.Type) => {
  const { account: _, ...quote } = input;
  return quote;
};

/** What quotes.spend compares for a placing: the quote it was given, and the part each field is. */
export const placeSpend = { parts: PLACE_PARTS, shown: placeQuote };

/**
 * Placing, once the person's approval is in and the quote is spent (`found`, from quotes.spend
 * with placeSpend): price again, refuse any change, then send the order as the
 * request the person approved. Served once the route is confirmed; until then the contract
 * refuses (README, "Confirming a route").
 */
export const placeOrderOnceConfirmed = (
  input: typeof placeOrder.input.Type,
  found: {
    readonly kept: Readonly<Record<string, string>>;
    readonly approval: PersonApproved<typeof placeOrder>;
  }
) =>
  Effect.gen(function* place() {
    const kept: Approved = {
      account: input.account,
      cart: found.kept.cart ?? "",
      payment: found.kept.payment ?? "",
      quote: placeQuote(input),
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
    const placed = yield* placing(kept, found.approval);
    yield* note({ order: placed.order, state: placed.state });
    return placed;
  });
