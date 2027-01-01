import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import type { json } from "web-sessions/contracts";

import {
  activateCoupon,
  cancelOrder,
  Changed,
  editOrder,
  listCoupons,
  listOrders,
  listReceipts,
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
  ShopRefused,
  signIn,
  UnexpectedAnswer,
  viewCumulus,
  viewOrder,
  viewReceipt,
} from "../src/contracts.ts";
import { makeShop } from "../stand-in/shop.ts";
import {
  callApproved,
  fromAgent,
  placeApproved,
  SLOT,
  throughShop,
  TODAY,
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

test("an order reads with its lines; reorder puts them back in the cart", async () => {
  const result = await withShop(() =>
    Effect.gen(function* past() {
      const { orders } = yield* call(listOrders, {});
      const order = yield* call(viewOrder, { order: "ord-past1" });
      const cart = yield* call(reorder, { order: "ord-past1" });
      return { cart, order, orders };
    })
  );
  assert.ok(result._tag === "Success", String(result));
  const { cart, order, orders } = result.success;
  const listed = {
    delivery: { end: "2026-11-20T09:00:00", start: "2026-11-20T09:00:00" },
    id: "ord-past1",
    number: "4000000",
    state: "delivered",
    total: 730,
  } as const;
  assert.deepEqual(orders, [listed]);
  assert.deepEqual(order, {
    ...listed,
    address: "Example Street 1, 8000 Sampletown",
    cancellable: false,
    fee: 0,
    lines: [
      {
        delivered: 2,
        name: "Alpine · Whole milk",
        price: 175,
        product: "100000002",
        quantity: 2,
        total: 350,
      },
      {
        delivered: 1,
        name: "Tomatoes",
        price: 380,
        product: "100000009",
        quantity: 1,
        total: 380,
      },
    ],
    placed: "2026-11-20T09:00:00",
  });
  assert.deepEqual(
    cart.lines.map((line) => [line.product.id, line.quantity]),
    [
      ["100000001", 2],
      ["100000002", 2],
      ["100000009", 1],
    ]
  );
});

test("until an order is packed nothing says what came or what it came to", async () => {
  const result = await withShop(() =>
    placed.pipe(Effect.flatMap((order) => call(viewOrder, { order })))
  );
  assert.ok(result._tag === "Success", String(result));
  const { cancellable, fee, lines, number, total } = result.success;
  assert.deepEqual(
    { cancellable, fee, number, total },
    { cancellable: true, fee: 990, number: "4000001", total: 1380 }
  );
  assert.deepEqual(lines, [
    { name: "Oat drink", price: 195, product: "100000001", quantity: 2 },
  ]);
});

for (const [status, state, open] of [
  ["PLACED", "placed", true],
  ["PACKING", "in-preparation", true],
  ["SENT", "on-the-way", true],
  ["DELIVERED", "delivered", false],
  ["CANCELLED", "cancelled", false],
  ["REJECTED", "rejected", false],
] as const) {
  test(`an order the shop says is ${status} is ${state}${open ? ", and still open" : ""}`, async () => {
    const result = await withShop(({ shop }) =>
      Effect.gen(function* states() {
        shop.control.setOrderStatus("ord-past1", status);
        const all = yield* call(listOrders, {});
        const still = yield* call(listOrders, { open: true });
        return { all: all.orders, still: still.orders };
      })
    );
    assert.ok(result._tag === "Success", String(result));
    assert.equal(result.success.all[0]?.state, state);
    assert.equal(result.success.still.length, open ? 1 : 0);
  });
}

test("an order in a state the shop's pages do not know is not read as another", async () => {
  const result = await withShop(({ shop }) => {
    shop.control.setOrderStatus("ord-past1", "LOST");
    return call(listOrders, {});
  });
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
  assert.match(result.failure.reason, /orders\.\*\.deliveryState/u);
});

const LIST = "/ordergateway/public/web/v1/customers/customer-orders";

/** The shop's order list, asked for through web-sessions, and which pages of it were. */
const listed = async (
  limit: number,
  older: number,
  answerPage: (page: string) => string = (page) => page
) => {
  const calls: (typeof json.input.Type)[] = [];
  const shop = makeShop({ today: TODAY });
  shop.control.pastOrders(older);
  const through = throughShop(shop, calls);
  const result = await withShop(() => call(listOrders, { limit }), {
    webSessions: (input) =>
      through({
        ...input,
        query: { ...input.query, page: answerPage(input.query?.page ?? "") },
      }),
  });
  assert.ok(result._tag === "Success", String(result));
  assert.ok(calls.every(({ path }) => path === LIST));
  return {
    ids: result.success.orders.map(({ id }) => id),
    mayHaveMore: result.success.mayHaveMore,
    pages: calls.length,
  };
};

/** The open orders among `older` past ones, of which the ones named are still to be delivered. */
const openAmong = async (
  older: number,
  undelivered: readonly string[],
  limit: number
) => {
  const result = await withShop(({ shop }) => {
    shop.control.pastOrders(older);
    for (const id of undelivered) {
      shop.control.setOrderStatus(id, "PLACED");
    }
    return call(listOrders, { limit, open: true });
  });
  assert.ok(result._tag === "Success", String(result));
  const { looked, mayHaveMore, orders } = result.success;
  return { ids: orders.map(({ id }) => id), looked, mayHaveMore };
};

test("an open order behind closed ones is found, also past the first `limit` and the first page", async () => {
  assert.deepEqual(await openAmong(5, ["ord-older3"], 2), {
    ids: ["ord-older3"],
    looked: 6,
    mayHaveMore: false,
  });
  assert.deepEqual(await openAmong(15, ["ord-older12"], 2), {
    ids: ["ord-older12"],
    looked: 16,
    mayHaveMore: false,
  });
});

test("open orders that were not all looked for, or that the limit left out, are said to be more", async () => {
  // The 41 orders are five pages, of which three are read.
  assert.deepEqual(await openAmong(40, ["ord-older35"], 2), {
    ids: [],
    looked: 30,
    mayHaveMore: true,
  });
  assert.deepEqual(await openAmong(5, ["ord-older2", "ord-older3"], 1), {
    ids: ["ord-older2"],
    looked: 6,
    mayHaveMore: true,
  });
});

test("orders are read page by page until there are enough, or no more", async () => {
  const first = await listed(5, 30);
  assert.deepEqual([first.ids.length, first.pages], [5, 1]);
  assert.equal(first.mayHaveMore, true);
  const enough = await listed(15, 30);
  assert.deepEqual([enough.ids.length, enough.pages], [15, 2]);
  assert.deepEqual(
    [enough.ids[0], enough.ids[14]],
    ["ord-past1", "ord-older14"]
  );
  const all = await listed(50, 11);
  assert.deepEqual([all.ids.length, all.pages], [12, 2]);
  assert.equal(all.mayHaveMore, false);
});

test("a page that brings no order not read yet ends the list", async () => {
  const same = await listed(50, 30, () => "0");
  assert.deepEqual([same.ids.length, same.pages], [10, 2]);
  assert.equal(same.mayHaveMore, true);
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
        slot: "2099060318",
      });
      const { expires: _, was: __, ...rest } = quoted;
      const move = { ...rest, account: ACCOUNT };
      // Waiting for the person is not their approval.
      const waiting = yield* Effect.result(call(reslotOrder, move, fromAgent));
      const moved = yield* callApproved(reslotOrder, move);
      const again = yield* call(previewReslot, {
        account: ACCOUNT,
        order,
        slot: "2099060418",
      });
      const { expires: ___, was: ____, ...next } = again;
      const second = { ...next, account: ACCOUNT };
      shop.control.fillSlot("2099060418");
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
  assert.deepEqual(moved.delivery, {
    end: "2099-06-03T20:00:00",
    start: "2099-06-03T18:00:00",
  });
  assert.ok(taken._tag === "Failure" && taken.failure instanceof Changed);
  assert.deepEqual(taken.failure.what, ["slot"]);
});

test("a move is not priced when the shop does not name the new slot's fee", async () => {
  const result = await withShop(({ shop }) =>
    Effect.gen(function* unpriced() {
      const order = yield* placed;
      shop.control.hideFees();
      return yield* call(previewReslot, { order, slot: "2099060318" });
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof ShopRefused);
  assert.match(result.failure.reason, /does not name both slots' fees/u);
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
  assert.deepEqual(card, { number: "0000000000000", points: 1234 });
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
