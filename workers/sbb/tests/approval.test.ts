// Spending and sending in the person's name: the contracts are marked, the describe lines say what,
// which account and how much, and without a signed-in session a call stops before the person's
// approval is spent.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import {
  buyParking,
  buyTicket,
  claimCompensation,
  describeLostProperty,
  describeRefund,
  describeTicketPurchase,
  easyRideCheckIn,
  NeedsAnotherRoute,
  refundTicket,
  reportLostProperty,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const gate = new GateStandIn();

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const worker = serve(...functions, gate.consume).pipe(
    Layer.provide(settings.of({ language: "en", quote_minutes: 10 })),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  return await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
};

const purchase = {
  account: "personal",
  class: "second" as const,
  journey: {
    departure: "2026-12-11T08:32:00+01:00",
    from: "Bern",
    to: "Lausanne",
  },
  product: "Point-to-point ticket, Half Fare",
  quote: "quote-1",
  total: { amount: 38.5, currency: "CHF" as const },
  travellers: [],
};

test("what spends or sends in the person's name is marked so", () => {
  assert.equal(buyTicket.onBehalf, "spends");
  assert.equal(buyParking.onBehalf, "spends");
  assert.equal(easyRideCheckIn.onBehalf, "spends");
  assert.equal(refundTicket.onBehalf, "sends");
  assert.equal(claimCompensation.onBehalf, "sends");
  assert.equal(reportLostProperty.onBehalf, "sends");
});

test("an approved purchase without a signed-in session stops before the approval is spent", async () => {
  gate.clear();
  gate.allow(buyTicket, purchase, "s_1");
  const result = await run(
    call(buyTicket, purchase, { metadata: { __harness_session: "s_1" } })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute
  );
  // The gate was never asked for the receipt: the person's allow is still there.
  assert.equal(gate.asked.length, 0);
  assert.equal(gate.size, 1);
});

test("the person reads what, from which account and for how much", async () => {
  const bought = await run(
    call(describeTicketPurchase, { arguments: purchase })
  );
  assert.ok(bought._tag === "Success");
  assert.equal(
    bought.success.summary,
    'Buy "Point-to-point ticket, Half Fare", second class, "Bern" to "Lausanne" leaving "2026-12-11T08:32:00+01:00", from SBB account "personal", for CHF 38.50'
  );

  const refund = await run(
    call(describeRefund, {
      arguments: {
        fee: { amount: 10, currency: "CHF" },
        journey: null,
        quote: "quote-2",
        refund: { amount: 28.5, currency: "CHF" },
        ticket: "t-1",
      },
    })
  );
  assert.ok(refund._tag === "Success");
  assert.equal(
    refund.success.summary,
    "Refund ticket t-1 on the default SBB account: SBB pays back CHF 28.50 and keeps CHF 10.00"
  );

  const lost = await run(
    call(describeLostProperty, {
      arguments: {
        item: "a blue umbrella",
        when: "2026-12-11T08:00:00+01:00",
        where: "on IC 1",
      },
    })
  );
  assert.ok(lost._tag === "Success");
  assert.match(lost.success.summary, /^Report to SBB's lost property/u);
});
