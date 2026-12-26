// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const slot = {
  end: "2026-12-25T10:00",
  id: "s1",
  start: "2026-12-25T09:00",
};

test("every write refuses a field it does not take, by its name", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "migros::account::payment": {},
        "migros::account::sign-in": {},
        "migros::cart::add": { product: "1" },
        "migros::cart::remove": { product: "1" },
        "migros::cart::set": { product: "1", quantity: 0 },
        "migros::cart::substitute": { product: "1", substitution: "similar" },
        "migros::checkout::place": {
          account: "home",
          currency: "CHF",
          fees: 990,
          lines: [{ name: "Milk", product: "1", quantity: 1, total: 180 }],
          payment: "card",
          products: 180,
          quote: "q1",
          slot,
          total: 1170,
        },
        "migros::cumulus::activate": { coupon: "c1" },
        "migros::cumulus::deactivate": { coupon: "c1" },
        "migros::cumulus::redeem": { voucher: "v1" },
        "migros::list::to-cart": { list: "l1" },
        "migros::order::cancel": {
          account: "home",
          currency: "CHF",
          order: "o1",
          total: 1170,
        },
        "migros::order::edit": {
          account: "home",
          changes: [{ product: "1", quantity: 0 }],
          currency: "CHF",
          order: "o1",
          quote: "q1",
          total: 990,
        },
        "migros::order::reorder": { order: "o1" },
        "migros::order::reslot": {
          account: "home",
          currency: "CHF",
          fee: 0,
          order: "o1",
          quote: "q1",
          slot,
          total: 1170,
        },
        "migros::slot::unwatch": { watch: "w1" },
        "migros::slot::watch": { zip: "8001" },
        "migros::watch::check": {},
      },
      exported: Object.values(contracts),
      takesMore: {
        "migros::watch::check":
          "Its schedule runs it, and iii's cron worker sends the whole tick.",
      },
    }),
    []
  );
});
