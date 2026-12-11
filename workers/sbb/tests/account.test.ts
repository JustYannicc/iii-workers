import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  buyTicket,
  refundTicket,
  Changed,
  NotThroughApproval,
  QuoteGone,
  claimCompensation,
  getProfile,
  listFavourites,
  listPaymentMethods,
  listTravellers,
  onTravelcardExpiring,
  reportLostProperty,
  easyRideCheckIn,
  easyRideTrips,
  listTickets,
  listTravelcards,
  NeedsAnotherRoute,
  NotPossible,
  PHONE,
  presentTicket,
  WEB,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";

const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) => {
  const events: WideEvent[] = [];
  const worker = serve(...functions).pipe(
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

const refusal = (result: {
  readonly _tag: string;
  readonly failure?: unknown;
}) => {
  assert.equal(result._tag, "Failure");
  return result.failure;
};

await test("the account's reads wait for the signed-in web route and say so", async () => {
  for (const effect of [
    call(listTickets, { account: "personal" }),
    call(listTravelcards, {}),
    call(easyRideTrips, { from: "2026-12-01" }),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one test engine at a time keeps each call's events apart
    const { events, result } = await run(
      effect as Effect.Effect<unknown, unknown, IIIWorker>
    );
    const failed = refusal(result);
    assert.ok(failed instanceof NeedsAnotherRoute);
    assert.equal(failed.route, WEB);
    assert.equal(events[0]?.failure, "NeedsAnotherRoute");
  }
});

await test("buying takes a quote of exactly what will be bought, and waits for its route", async () => {
  const { events, result } = await run(
    call(buyTicket, {
      class: "second",
      journey: {
        departure: "2026-12-11T08:32:00+01:00",
        from: "Bern",
        to: "Lausanne",
      },
      product: "Point-to-point ticket, Half Fare",
      quote: "quote-1",
      total: { amount: 38.5, currency: "CHF" },
      travellers: [],
    })
  );
  const failed = refusal(result);
  assert.ok(failed instanceof NeedsAnotherRoute);
  assert.equal(failed.capability, "buying a ticket");
  assert.deepEqual(events[0]?.sbb, { needs_route: "sbb::tickets::buy" });
  assert.equal(buyTicket.readOnly, false);
  // The spend's failures are in its contract, so a caller can handle each one.
  const { error } = buyTicket;
  assert.ok(error !== undefined);
  const isFailure = Schema.is(error);
  assert.ok(isFailure(new NotThroughApproval({ quote: "quote-1" })));
  assert.ok(isFailure(new QuoteGone({ quote: "quote-1", why: "used" })));
  assert.ok(isFailure(new Changed({ detail: "price", what: ["total"] })));
  // A refund binds to its quote the same way.
  const refundError = refundTicket.error;
  assert.ok(refundError !== undefined);
  assert.ok(
    Schema.is(refundError)(new NotThroughApproval({ quote: "quote-2" }))
  );
  assert.ok(
    Schema.is(refundError)(new Changed({ detail: "fee", what: ["fee"] }))
  );
});

await test("EasyRide check-in waits for the phone, not for a server", async () => {
  const { result } = await run(call(easyRideCheckIn, {}));
  const failed = refusal(result);
  assert.ok(failed instanceof NeedsAnotherRoute);
  assert.equal(failed.route, PHONE);
});

await test("showing a ticket at inspection is not possible, and says what to use instead", async () => {
  const { result } = await run(call(presentTicket, { id: "t-1" }));
  const failed = refusal(result);
  assert.ok(failed instanceof NotPossible);
  assert.match(failed.reason, /sbb::tickets::document/u);
});

await test("a price outside what a ticket can cost is refused before the handler runs", async () => {
  const { result } = await run(
    call(buyTicket, {
      class: "second",
      journey: {
        departure: "2026-12-11T08:32:00+01:00",
        from: "Bern",
        to: "Lausanne",
      },
      product: "x",
      quote: "quote-1",
      total: { amount: -1, currency: "CHF" },
      travellers: [],
    })
  );
  assert.equal(result._tag, "Failure");
  assert.ok(!(result.failure instanceof NeedsAnotherRoute));
});

await test("every capability added beside tickets waits for the web route", async () => {
  for (const effect of [
    call(getProfile, {}),
    call(listTravellers, {}),
    call(listPaymentMethods, {}),
    call(listFavourites, {}),
    call(claimCompensation, { ticket: "t-1" }),
    call(reportLostProperty, {
      item: "a blue umbrella",
      when: "2026-12-11T08:00:00+01:00",
      where: "IC 1",
    }),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one test engine at a time keeps each call's events apart.
    const ran = await run(effect as Effect.Effect<unknown, unknown, IIIWorker>);
    const failed = refusal(ran.result);
    assert.ok(failed instanceof NeedsAnotherRoute);
    assert.equal(failed.route, WEB);
  }
});

await test("the events hand back what they are raised with", async () => {
  const event = {
    days_left: 7,
    travelcard: {
      class: "second" as const,
      product: "Half Fare",
      renews: false,
      valid_from: "2026-01-01",
      valid_until: "2026-12-18",
      zones: [],
    },
    until: "2026-12-18",
  };
  const ran = await run(call(onTravelcardExpiring, event));
  assert.equal(ran.result._tag, "Success");
  assert.deepEqual(
    ran.result._tag === "Success" ? ran.result.success : undefined,
    event
  );
});
