// What needs another route refuses, says why and what is planned, and sends nothing; buying is a
// quote and then a purchase bound to that quote.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import {
  accountSettings,
  buy,
  cancelRegistration,
  checkIn,
  follow,
  invitations,
  myTicket,
  NeedsAnotherRoute,
  NotPossible,
  quote,
  register,
  registrationForm,
  unfollow,
} from "../src/contracts.ts";
import { luma, ok } from "./fixtures.ts";

const price = { amount: 2500, currency: "usd", is_flexible: false };

/** A quote as luma::registration::quote would give it. */
const quoted = {
  event_id: "evt-A1",
  event_name: "Winter meetup",
  quantity: 2,
  quote: "q-1",
  start_at: "2099-01-15T18:00:00.000Z",
  ticket_type: { id: "ttype-Paid", name: "Standard" },
  total: { ...price, amount: 5000 },
  unit_price: price,
};

const refusing: readonly Effect.Effect<unknown, unknown, IIIWorker>[] = [
  call(registrationForm, { event_id: "evt-A1" }),
  call(register, { event_id: "evt-A1" }),
  call(quote, { event_id: "evt-A1", ticket_type_id: "ttype-Paid" }),
  call(cancelRegistration, { event_id: "evt-A1" }),
  call(myTicket, { event_id: "evt-A1" }),
  call(follow, { calendar_id: "cal-A1" }),
  call(unfollow, { calendar_id: "cal-A1" }),
  call(invitations, {}),
  call(checkIn, { event_id: "evt-A1", guest: "g-abc" }),
];

// Buying asks for a person's approval first: tests/buy.test.ts.
await test("each guest action and check-in refuses with NeedsAnotherRoute and sends nothing", async () => {
  const outcomes = await Promise.all(
    refusing.map(async (attempt) => {
      const { run, sent } = luma(ok({}));
      return { result: await run(attempt), sent };
    })
  );
  for (const { result, sent } of outcomes) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
    );
    assert.match(result.failure.route, /web-sessions/u);
    assert.deepEqual(sent, []);
  }
});

await test("buying takes a whole quote: the event, the ticket, the price and the total the person approves", () => {
  const accepts = Schema.is(buy.input);
  assert.ok(accepts(quoted));
  // Naming an event and a price without a quote is not a purchase.
  assert.equal(
    accepts({ event_id: "evt-A1", price, ticket_type_id: "ttype-Paid" }),
    false
  );
  const { quote: _id, ...unquoted } = quoted;
  assert.equal(accepts(unquoted), false);
  const { total: _total, ...untotalled } = quoted;
  assert.equal(accepts(untotalled), false);
});

await test("changing the account itself is NotPossible", async () => {
  const { run, sent } = luma(ok({}));
  const result = await run(call(accountSettings, { what: "delete" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotPossible);
  assert.deepEqual(sent, []);
});
