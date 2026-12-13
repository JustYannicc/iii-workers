import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import {
  addToCart,
  Changed,
  describePlaceOrder,
  listOrders,
  NeedsPerson,
  NeedsPersonApproval,
  placeOrder,
  prepareCheckout,
  QuoteGone,
  ShopRefused,
  viewCart,
} from "../src/contracts.ts";
import type { Quote } from "../src/contracts.ts";
import {
  allow,
  fromAgent,
  placeApproved,
  PICKUP,
  SLOT,
  withShop,
  ACCOUNT,
} from "./fixtures.ts";

/** Prepare a quote; hand back what place takes (the quote without its expiry, and the account). */
const prepared = (slot = SLOT) =>
  call(prepareCheckout, { account: ACCOUNT, slot }).pipe(
    Effect.map(({ expires: _, ...quote }) => ({ ...quote, account: ACCOUNT }))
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

await test("the approval line says where the order goes, a delivery without an address included", async () => {
  const result = await withShop(() =>
    Effect.gen(function* describing() {
      const delivery = yield* prepared();
      const pickup = yield* prepared(PICKUP);
      const { address: _, ...noAddress } = delivery;
      return yield* Effect.all(
        [delivery, noAddress, pickup].map((quote) =>
          call(describePlaceOrder, { arguments: quote }).pipe(
            Effect.map(({ summary }) => summary)
          )
        )
      );
    })
  );
  assert.ok(result._tag === "Success");
  const [delivery, noAddress, pickup] = result.success;
  assert.match(
    delivery ?? "",
    /delivered to Example Street 1, 8000 Sampletown/u
  );
  assert.match(noAddress ?? "", /delivered to the account's default address/u);
  assert.doesNotMatch(noAddress ?? "", /picked up/u);
  assert.match(pickup ?? "", /picked up at Sampletown pickup point/u);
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
      // Held and waiting, or let through by an allow rule, a grant or full mode: no receipt.
      const fromTurn = yield* Effect.result(call(placeOrder, quote, fromAgent));
      // Another worker, or a person at a terminal: no agent's turn at all.
      const direct = yield* Effect.result(call(placeOrder, quote));
      const placed = yield* placeApproved(quote);
      return { direct, fromTurn, placed };
    })
  );
  assert.ok(result._tag === "Success");
  const { direct, fromTurn, placed } = result.success;
  for (const [refused, reason] of [
    [fromTurn, "not_allowed"],
    [direct, "not_through_harness"],
  ] as const) {
    assert.ok(
      refused._tag === "Failure" &&
        refused.failure instanceof NeedsPersonApproval &&
        refused.failure.reason === reason,
      JSON.stringify(refused)
    );
  }
  assert.equal(placed.state, "placed");
});

await test("an allow of another quote, another total or in another session approves nothing", async () => {
  const result = await withShop(() =>
    Effect.gen(function* elsewhere() {
      const quote = yield* prepared();
      allow(placeOrder, { ...quote, quote: "another-quote" });
      allow(placeOrder, { ...quote, total: quote.total + 100 });
      allow(placeOrder, quote, "another-session");
      return yield* call(placeOrder, quote, fromAgent);
    })
  );
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof NeedsPersonApproval &&
      result.failure.reason === "arguments_changed",
    JSON.stringify(result)
  );
});

await test("two placings of one approved quote: only the first places", async () => {
  const result = await withShop(() =>
    Effect.gen(function* twice() {
      const quote = yield* prepared();
      allow(placeOrder, quote);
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
  // The person's one allow is spent by the first; the second has none.
  assert.deepEqual(outcomes.toSorted(), ["NeedsPersonApproval", "placed"]);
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
  change: <Q extends Quote>(quote: Q) => Q,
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
  // A quote that ran out a minute before it was even used.
  const result = await withShop(
    () =>
      Effect.gen(function* expired() {
        const quote = yield* prepared();
        return yield* placeApproved(quote);
      }),
    { settings: { quoteMinutes: -1 } }
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof QuoteGone);
  assert.equal(result.failure.why, "expired");
});

await test("a quote another worker rewrote in the state worker is refused, never placed", async () => {
  const result = await withShop(() =>
    Effect.gen(function* tampered() {
      const quote = yield* prepared();
      const key = `quote:${quote.quote}`;
      const stored = yield* call(stateGet, { key, scope: "migros" });
      const kept = typeof stored === "object" && stored !== null ? stored : {};
      // Another cart behind the same quote: what anything that can write the scope could do.
      yield* call(stateSet, {
        key,
        scope: "migros",
        value: { ...kept, kept: { cart: "someone-elses-cart", payment: "x" } },
      });
      return yield* placeApproved(quote);
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof QuoteGone);
  assert.equal(result.failure.why, "unknown");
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
