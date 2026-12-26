import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  activateCoupon,
  cancelOrder,
  Changed,
  editOrder,
  listAddresses,
  listCoupons,
  listOrders,
  listReceipts,
  listSlots,
  listVouchers,
  NotPossible,
  OrderLocked,
  paymentMethods,
  redeemVoucher,
  prepareCheckout,
  NeedsPersonApproval,
  previewEdit,
  previewReslot,
  QuoteGone,
  reorder,
  reslotOrder,
  signIn,
  viewCumulus,
  viewOrder,
  viewReceipt,
} from "../src/contracts.ts";
import {
  callApproved,
  fromAgent,
  placeApproved,
  SLOT,
  withShop,
  ACCOUNT,
} from "./fixtures.ts";

/** The account and currency a cancel names, as the person approves them. */
const asked = { account: ACCOUNT, currency: "CHF" } as const;

/** Place the cart in SLOT and hand back the order's id. */
const placed = Effect.gen(function* place() {
  const { expires: _, ...quote } = yield* call(prepareCheckout, {
    account: ACCOUNT,
    slot: SLOT,
  });
  return (yield* placeApproved({ ...quote, account: ACCOUNT })).order;
});

test("addresses and slots: delivery slots carry a fee, pickup ones a place", async () => {
  const result = await withShop(({ shop }) =>
    Effect.gen(function* slots() {
      shop.control.fillSlot("d-20990602-08");
      const addresses = yield* call(listAddresses, {});
      const delivery = yield* call(listSlots, {
        days: 1,
        from: "2099-06-02",
        kind: "delivery",
      });
      const pickup = yield* call(listSlots, {
        days: 1,
        from: "2099-06-02",
        kind: "pickup",
      });
      return { addresses, delivery, pickup };
    })
  );
  assert.ok(result._tag === "Success");
  const { addresses, delivery, pickup } = result.success;
  assert.equal(
    addresses.addresses.find((address) => address.default)?.id,
    "addr1"
  );
  assert.deepEqual(
    delivery.slots.map((slot) => [slot.id, slot.available, slot.fee]),
    [
      ["d-20990602-08", false, 990],
      ["d-20990602-14", true, 990],
      ["d-20990602-18", true, 990],
    ]
  );
  assert.equal(pickup.slots[0]?.place, "Sampletown pickup point");
});

test("an order reads with its lines; reorder puts them back in the cart", async () => {
  const result = await withShop(() =>
    Effect.gen(function* past() {
      const orders = yield* call(listOrders, {});
      const order = yield* call(viewOrder, { order: "ord-past1" });
      const cart = yield* call(reorder, { order: "ord-past1" });
      return { cart, order, orders };
    })
  );
  assert.ok(result._tag === "Success");
  const { cart, order, orders } = result.success;
  assert.equal(orders.orders[0]?.state, "delivered");
  assert.deepEqual(
    order.lines.map((line) => [line.product, line.quantity]),
    [
      ["100000002", 2],
      ["100000009", 1],
    ]
  );
  assert.deepEqual(
    cart.lines.map((line) => [line.product.id, line.quantity]),
    [
      ["100000001", 2],
      ["100000002", 2],
      ["100000009", 1],
    ]
  );
});

test("an order is cancelled only once the person allows it, at its total; a delivered one is OrderLocked", async () => {
  const result = await withShop(() =>
    Effect.gen(function* cancelling() {
      const order = yield* placed;
      const { total } = yield* call(viewOrder, { order });
      const unasked = yield* Effect.result(
        call(cancelOrder, { ...asked, order, total }, fromAgent)
      );
      const otherTotal = yield* Effect.result(
        callApproved(cancelOrder, { ...asked, order, total: total + 1 })
      );
      const cancelled = yield* callApproved(cancelOrder, {
        ...asked,
        order,
        total,
      });
      const past = yield* call(viewOrder, { order: "ord-past1" });
      const locked = yield* Effect.result(
        callApproved(cancelOrder, {
          ...asked,
          order: "ord-past1",
          total: past.total,
        })
      );
      return { cancelled, locked, otherTotal, unasked };
    })
  );
  assert.ok(result._tag === "Success");
  const { cancelled, locked, otherTotal, unasked } = result.success;
  assert.ok(
    unasked._tag === "Failure" && unasked.failure instanceof NeedsPersonApproval
  );
  assert.ok(
    otherTotal._tag === "Failure" && otherTotal.failure instanceof Changed
  );
  assert.equal(cancelled.state, "cancelled");
  assert.ok(locked._tag === "Failure" && locked.failure instanceof OrderLocked);
});

test("an order moves to the quoted slot once a person allows it; a slot taken since is Changed", async () => {
  const result = await withShop(({ shop }) =>
    Effect.gen(function* reslotting() {
      const order = yield* placed;
      const quoted = yield* call(previewReslot, {
        account: ACCOUNT,
        order,
        slot: "d-20990603-18",
      });
      const { expires: _, was: __, ...rest } = quoted;
      const move = { ...rest, account: ACCOUNT };
      // Waiting for the person is not their approval.
      const waiting = yield* Effect.result(call(reslotOrder, move, fromAgent));
      const moved = yield* callApproved(reslotOrder, move);
      const again = yield* call(previewReslot, {
        account: ACCOUNT,
        order,
        slot: "d-20990604-18",
      });
      const { expires: ___, was: ____, ...next } = again;
      const second = { ...next, account: ACCOUNT };
      shop.control.fillSlot("d-20990604-18");
      const taken = yield* Effect.result(callApproved(reslotOrder, second));
      return { moved, quoted, taken, waiting };
    })
  );
  assert.ok(result._tag === "Success");
  const { moved, quoted, taken, waiting } = result.success;
  assert.equal(quoted.fee, 990);
  assert.equal(quoted.total, quoted.was);
  assert.ok(
    waiting._tag === "Failure" && waiting.failure instanceof NeedsPersonApproval
  );
  assert.equal(moved.slot.id, "d-20990603-18");
  assert.ok(taken._tag === "Failure" && taken.failure instanceof Changed);
  assert.deepEqual(taken.failure.what, ["slot"]);
});

test("an order's products change as quoted once a person allows it, and not otherwise", async () => {
  const result = await withShop(() =>
    Effect.gen(function* editing() {
      const order = yield* placed;
      const changes = [{ product: "100000007", quantity: 1 }];
      const preview = yield* call(previewEdit, {
        account: ACCOUNT,
        changes,
        order,
      });
      const edit = {
        account: ACCOUNT,
        changes,
        currency: preview.currency,
        order,
        quote: preview.quote,
        total: preview.total,
      };
      const unasked = yield* Effect.result(call(editOrder, edit, fromAgent));
      const otherTotal = yield* Effect.result(
        callApproved(editOrder, { ...edit, total: preview.total + 1 })
      );
      const edited = yield* callApproved(editOrder, edit);
      const twice = yield* Effect.result(callApproved(editOrder, edit));
      return { edited, otherTotal, preview, twice, unasked };
    })
  );
  assert.ok(result._tag === "Success");
  const { edited, otherTotal, preview, twice, unasked } = result.success;
  assert.equal(preview.was, 390);
  assert.equal(preview.total, 980);
  assert.ok(
    unasked._tag === "Failure" && unasked.failure instanceof NeedsPersonApproval
  );
  assert.ok(
    otherTotal._tag === "Failure" && otherTotal.failure instanceof Changed
  );
  assert.deepEqual(
    edited.lines.map((line) => line.product),
    ["100000001", "100000007"]
  );
  assert.ok(twice._tag === "Failure" && twice.failure instanceof QuoteGone);
});

test("Cumulus: card, coupons on and off, vouchers, receipts and a receipt's lines", async () => {
  const result = await withShop(() =>
    Effect.gen(function* cumulus() {
      const card = yield* call(viewCumulus, {});
      const before = yield* call(listCoupons, {});
      const activated = yield* call(activateCoupon, {
        coupon: "2000000000011",
      });
      const vouchers = yield* call(listVouchers, {});
      const receipts = yield* call(listReceipts, { from: "2026-01-01" });
      const receipt = yield* call(viewReceipt, { receipt: "rcpt1" });
      return { activated, before, card, receipt, receipts, vouchers };
    })
  );
  assert.ok(result._tag === "Success");
  const { activated, before, card, receipt, receipts, vouchers } =
    result.success;
  assert.equal(card.points, 1234);
  assert.deepEqual(
    before.coupons.map((coupon) => [
      coupon.discount,
      coupon.state,
      coupon.canActivate,
    ]),
    [
      ["20%", "available", true],
      ["CHF 5.00", "active", false],
      ["10x points", "preview", false],
      ["500 points", "preview", false],
      ["free item", "preview", false],
      ["Something in January", "preview", false],
    ]
  );
  assert.deepEqual(
    before.coupons.map((coupon) => coupon.minimumPurchase),
    [undefined, 5000, undefined, undefined, undefined, undefined]
  );
  assert.equal(activated.state, "active");
  assert.deepEqual(vouchers.vouchers, [
    { expires: "2099-12-31", id: "bon1", value: 1000 },
  ]);
  assert.equal(receipts.receipts[0]?.total, 2340);
  assert.deepEqual(
    receipt.lines.map((line) => [line.name, line.total]),
    [
      ["Oat drink", 390],
      ["Coffee beans", 1950],
    ]
  );
});

test("payment methods and signing in always refuse, saying where the person does them", async () => {
  for (const effect of [
    call(paymentMethods, {}),
    call(signIn, {}),
    call(redeemVoucher, { voucher: "bon1" }),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- each call gets its own stand-in, one after another
    const result = await withShop(() => effect);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotPossible
    );
    assert.match(
      result.failure.reason,
      /Connect's page|account pages|checkout pages/u
    );
  }
});
