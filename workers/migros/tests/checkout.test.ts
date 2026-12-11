import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import {
  addToCart,
  Changed,
  listOrders,
  NeedsPerson,
  NotThroughApproval,
  placeOrder,
  prepareCheckout,
  QuoteGone,
  ShopRefused,
  viewCart,
} from "../src/contracts.ts";
import type { Quote } from "../src/contracts.ts";
import {
  fromAgent,
  held,
  hold,
  placeApproved,
  PICKUP,
  SLOT,
  withShop,
} from "./fixtures.ts";

/** Prepare a quote; hand back what place takes (the quote without its expiry). */
const prepared = (slot = SLOT) =>
  call(prepareCheckout, { slot }).pipe(
    Effect.map(({ expires: _, ...quote }) => quote)
  );

await test("a quote shows lines, slot, address, the payment method's kind and the total", async () => {
  const result = await withShop(() => call(prepareCheckout, { slot: SLOT }));
  assert.ok(result._tag === "Success");
  const quote = result.success;
  assert.deepEqual(quote.lines, [
    { name: "Oat drink", product: "100000001", quantity: 2, total: 390 },
  ]);
  assert.equal(quote.kind, "delivery");
  assert.deepEqual(quote.slot, {
    end: "2099-06-02T16:00:00Z",
    id: SLOT,
    start: "2099-06-02T14:00:00Z",
  });
  assert.deepEqual(quote.address, {
    id: "addr1",
    label: "Example Street 1, 8000 Sampletown",
  });
  assert.equal(quote.payment, "twint");
  assert.equal(quote.products, 390);
  assert.equal(quote.fees, 990);
  assert.equal(quote.total, 1380);
  // The stand-in sends a card field beside the kind; nothing of it gets through.
  assert.equal(JSON.stringify(quote).includes("never-read"), false);
});

await test("pickup quotes carry the pickup point and no address", async () => {
  const result = await withShop(() => call(prepareCheckout, { slot: PICKUP }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.kind, "pickup");
  assert.equal(result.success.address, undefined);
  assert.equal(result.success.slot.place, "Sampletown pickup point");
});

await test("placing from an agent's turn orders exactly the quote, once", async () => {
  const result = await withShop(() =>
    Effect.gen(function* checkout() {
      const quote = yield* prepared();
      const placed = yield* placeApproved(quote);
      const cart = yield* call(viewCart, {});
      const orders = yield* call(listOrders, { open: true });
      const again = yield* Effect.result(placeApproved(quote));
      return { again, cart, orders, placed };
    })
  );
  assert.ok(result._tag === "Success");
  const { again, cart, orders, placed } = result.success;
  assert.deepEqual(placed, { order: "ord-1", state: "placed", total: 1380 });
  assert.equal(cart.lines.length, 0);
  assert.deepEqual(
    orders.orders.map((order) => order.id),
    ["ord-1"]
  );
  assert.ok(again._tag === "Failure" && again.failure instanceof QuoteGone);
  assert.equal(again.failure.why, "used");
});

await test("a placing no person allowed is refused, held or not, and the quote stays good", async () => {
  const result = await withShop(() =>
    Effect.gen(function* unheld() {
      const quote = yield* prepared();
      // An allow rule, an "approve always" grant or full mode: the call reaches us unheld.
      const fromTurn = yield* Effect.result(call(placeOrder, quote, fromAgent));
      // Held, but the person has not decided yet: a hold is not an approval.
      const record = hold(quote);
      const waiting = yield* Effect.result(call(placeOrder, quote, fromAgent));
      held.splice(held.indexOf(record), 1);
      // Another worker, or a person at a terminal: no agent's turn at all.
      const direct = yield* Effect.result(call(placeOrder, quote));
      const placed = yield* placeApproved(quote);
      return { direct, fromTurn, placed, waiting };
    })
  );
  assert.ok(result._tag === "Success");
  const { direct, fromTurn, placed, waiting } = result.success;
  for (const refused of [fromTurn, waiting, direct]) {
    assert.ok(
      refused._tag === "Failure" &&
        refused.failure instanceof NotThroughApproval
    );
  }
  assert.equal(placed.state, "placed");
});

await test("the gate holding another quote, another total or another session approves nothing", async () => {
  const result = await withShop(() =>
    Effect.gen(function* elsewhere() {
      const quote = yield* prepared();
      hold(
        { quote: "another-quote", total: quote.total },
        { decision: "allow" }
      );
      hold(
        { quote: quote.quote, total: quote.total + 100 },
        { decision: "allow" }
      );
      hold(quote, { decision: "deny" });
      hold(quote, { decision: "allow", session: "another-session" });
      return yield* call(placeOrder, quote, fromAgent);
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NotThroughApproval
  );
});

await test("two placings of one approved quote: only the first places", async () => {
  const result = await withShop(() =>
    Effect.gen(function* twice() {
      const quote = yield* prepared();
      hold(quote, { decision: "allow" });
      return yield* Effect.all(
        [
          Effect.result(call(placeOrder, quote, fromAgent)),
          Effect.result(call(placeOrder, quote, fromAgent)),
        ],
        { concurrency: "unbounded" }
      );
    })
  );
  assert.ok(result._tag === "Success");
  const outcomes = result.success.map((each) =>
    each._tag === "Success" ? "placed" : each.failure._tag
  );
  assert.deepEqual(outcomes.toSorted(), ["QuoteGone", "placed"]);
});

await test("another saved card of the same kind refuses with Changed: payment", async () => {
  const result = await withShop(({ shop }) =>
    Effect.gen(function* otherCard() {
      shop.control.setPayment("CARD", "pm-card-1");
      const quote = yield* prepared();
      shop.control.setPayment("CARD", "pm-card-2");
      return yield* placeApproved(quote);
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
  assert.deepEqual(result.failure.what, ["payment"]);
});

const changedBy = async (
  change: (quote: Quote) => Quote,
  world: (
    shop: Parameters<Parameters<typeof withShop>[0]>[0]["shop"]
  ) => void = () => {}
) =>
  await withShop(({ shop }) =>
    Effect.gen(function* changing() {
      const quote = yield* prepared();
      world(shop);
      return yield* placeApproved(change(quote));
    })
  );

await test("a quote edited after prepare is refused: what was approved must be what was quoted", async () => {
  const result = await changedBy((quote) => ({ ...quote, total: 1 }));
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
  assert.deepEqual(result.failure.what, ["total"]);
});

await test("a price that moved after the quote refuses with Changed: cart and total", async () => {
  const result = await changedBy(
    (quote) => quote,
    (shop) => {
      shop.control.setPrice("100000001", 250);
    }
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
  assert.deepEqual(result.failure.what, ["cart", "total"]);
});

await test("a slot taken after the quote refuses with Changed: slot", async () => {
  const result = await changedBy(
    (quote) => quote,
    (shop) => {
      shop.control.fillSlot(SLOT);
    }
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
  assert.deepEqual(result.failure.what, ["slot"]);
});

await test("another payment method after the quote refuses with Changed: payment", async () => {
  const result = await changedBy(
    (quote) => quote,
    (shop) => {
      shop.control.setPayment("CARD");
    }
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
  assert.deepEqual(result.failure.what, ["payment"]);
});

await test("a product added to the cart after the quote refuses with Changed: cart and total", async () => {
  const result = await withShop(() =>
    Effect.gen(function* added() {
      const quote = yield* prepared();
      yield* call(addToCart, { product: "100000010" });
      return yield* placeApproved(quote);
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof Changed);
  assert.deepEqual(result.failure.what, ["cart", "total"]);
});

await test("an expired quote is gone", async () => {
  const result = await withShop(() =>
    Effect.gen(function* expired() {
      const quote = yield* prepared();
      const key = `offer:${quote.quote}`;
      const stored = yield* call(stateGet, { key, scope: "migros" });
      const kept = typeof stored === "object" && stored !== null ? stored : {};
      yield* call(stateSet, {
        key,
        scope: "migros",
        value: { ...kept, expires: "2000-01-01T00:00:00.000Z" },
      });
      return yield* placeApproved(quote);
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof QuoteGone);
  assert.equal(result.failure.why, "expired");
});

await test("a payment the shop wants confirmed is NeedsPerson, not a hang", async () => {
  const result = await withShop(({ shop }) =>
    Effect.gen(function* confirm() {
      const quote = yield* prepared();
      shop.control.paymentConfirmation(true);
      return yield* placeApproved(quote);
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NeedsPerson);
  assert.equal(result.failure.why, "payment_confirmation");
});

await test("a slot that is not free cannot be quoted", async () => {
  const result = await withShop(({ shop }) =>
    Effect.sync(() => {
      shop.control.fillSlot(SLOT);
    }).pipe(Effect.andThen(call(prepareCheckout, { slot: SLOT })))
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof ShopRefused);
  assert.equal(result.failure.status, 409);
});
