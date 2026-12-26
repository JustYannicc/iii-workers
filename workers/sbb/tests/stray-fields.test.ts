// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const journey = { departure: "2026-12-25T09:00", from: "Olten", to: "Bern" };
const price = { amount: 0, currency: "CHF" };
const ticket = {
  class: "first",
  journey,
  product: "Ticket",
  quote: "q1",
  total: price,
  travellers: ["Ada"],
};

test("every write refuses a field it does not take, by its name", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "sbb::compensation::claim": { ticket: "t1" },
        "sbb::easyride::check-in": {},
        "sbb::easyride::check-out": {},
        "sbb::lost-property::report": {
          item: "Umbrella",
          when: "2026-12-25",
          where: "IC 8",
        },
        "sbb::parking::buy": {
          from: "2026-12-25",
          plate: "ZH 1",
          quote: "q1",
          station: "Olten",
          to: "2026-12-25",
          total: price,
        },
        "sbb::tickets::buy": ticket,
        "sbb::tickets::refund": {
          fee: price,
          journey,
          quote: "q1",
          refund: price,
          ticket: "t1",
        },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});

test("when a quote expires is no part of a purchase, which says so, and so is a field inside it", () => {
  const take = Schema.decodeUnknownSync(contracts.buyTicket.input);
  assert.throws(
    () =>
      take({
        ...ticket,
        expires: "2026-12-25T10:00:00Z",
        journey: { ...journey, by_way_of: "Bern" },
      }),
    /it takes no field (?:expires, journey\.by_way_of|journey\.by_way_of, expires)/u
  );
});
