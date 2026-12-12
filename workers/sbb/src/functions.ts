// The handlers. SBB offers a customer no API for their own account, so each capability fails with
// NeedsAnotherRoute, naming the route it needs: the person's signed-in SBB session, or their
// phone. Showing a ticket at inspection fails with NotPossible.
//
// What spends money or sends something in the person's name runs only on the person's approval of
// exactly that call (person-approval), checked after the route: without a signed-in session the
// call stops first, so no approval is used up on a call that could not act.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  buyParking,
  buyTicket,
  claimCompensation,
  describeCheckIn,
  describeClaim,
  describeLostProperty,
  describeParking,
  describeRefund,
  describeTicketPurchase,
  easyRideCheckIn,
  easyRideCheckOut,
  easyRideStatus,
  easyRideTrips,
  getProfile,
  IMPOSSIBLE,
  listFavourites,
  listOffers,
  listPaymentMethods,
  listTickets,
  listTravelcards,
  listTravellers,
  NeedsAnotherRoute,
  NotPossible,
  onJourneyDisrupted,
  onTicketBought,
  onTravelcardExpiring,
  ROUTES,
  presentTicket,
  quoteParking,
  quoteRefund,
  quoteTicket,
  refundTicket,
  reportLostProperty,
  ticketDocument,
} from "./contracts.ts";
import { centimes, spend } from "./quotes.ts";

/** The route a function needs and does not have: its failure, on the wide event too. */
const needsRoute = (contract: { readonly id: string }) =>
  Effect.gen(function* needsRouteHandler() {
    const log = yield* EvlogLogger;
    log.set({ sbb: { needs_route: contract.id } });
    return yield* new NeedsAnotherRoute(
      ROUTES.get(contract.id) ?? {
        capability: contract.id,
        route: "none named",
      }
    );
  });

const refuse = <I, O, E>(contract: FunctionSpec<I, O, E | NeedsAnotherRoute>) =>
  implement(contract, () => needsRoute(contract));

const whose = (account: string | undefined) =>
  account === undefined ? "the default SBB account" : `SBB account ${account}`;
const chf = (money: { readonly amount: number }) =>
  `CHF ${money.amount.toFixed(2)}`;

// Spending and sending. Each stops at the route; with one, the person's approval of exactly this
// call is spent next, then the action.
const buyTicketLive = implement(buyTicket, (input) =>
  Effect.gen(function* buying() {
    yield* needsRoute(buyTicket);
    const { quote, total, ...shown } = input;
    yield* spend(
      buyTicket,
      { account: input.account, quote, total: centimes(total) },
      { ...shown, total }
    );
    return yield* needsRoute(buyTicket);
  })
);

const buyParkingLive = implement(buyParking, (input) =>
  Effect.gen(function* parking() {
    yield* needsRoute(buyParking);
    const { quote, total, ...shown } = input;
    yield* spend(
      buyParking,
      { account: input.account, quote, total: centimes(total) },
      { ...shown, total }
    );
    return yield* needsRoute(buyParking);
  })
);

const refundTicketLive = implement(refundTicket, (input) =>
  Effect.gen(function* refunding() {
    yield* needsRoute(refundTicket);
    const { quote, ...shown } = input;
    yield* spend(
      refundTicket,
      { account: input.account, quote, total: centimes(input.refund) },
      shown
    );
    return yield* needsRoute(refundTicket);
  })
);

const claimCompensationLive = implement(claimCompensation, () =>
  Effect.gen(function* claiming() {
    yield* needsRoute(claimCompensation);
    yield* requirePersonApproval(claimCompensation);
    return yield* needsRoute(claimCompensation);
  })
);

const reportLostPropertyLive = implement(reportLostProperty, () =>
  Effect.gen(function* reporting() {
    yield* needsRoute(reportLostProperty);
    yield* requirePersonApproval(reportLostProperty);
    return yield* needsRoute(reportLostProperty);
  })
);

const easyRideCheckInLive = implement(easyRideCheckIn, () =>
  Effect.gen(function* checkingIn() {
    yield* needsRoute(easyRideCheckIn);
    yield* requirePersonApproval(easyRideCheckIn);
    return yield* needsRoute(easyRideCheckIn);
  })
);

// What the person approving reads: what, from which account, for how much.
const descriptions = [
  implementDescription(
    describeTicketPurchase,
    (input: typeof buyTicket.input.Type) =>
      `Buy ${input.product}, ${input.class} class, ${input.journey.from} to ${input.journey.to} leaving ${input.journey.departure}${input.travellers.length > 0 ? `, for ${input.travellers.join(", ")}` : ""}, from ${whose(input.account)}, for ${chf(input.total)}`
  ),
  implementDescription(
    describeParking,
    (input: typeof buyParking.input.Type) =>
      `Buy P+Rail parking at ${input.station} from ${input.from} to ${input.to} for ${input.plate}, from ${whose(input.account)}, for ${chf(input.total)}`
  ),
  implementDescription(
    describeRefund,
    (input: typeof refundTicket.input.Type) =>
      `Refund ticket ${input.ticket} on ${whose(input.account)}: SBB pays back ${chf(input.refund)} and keeps ${chf(input.fee)}`
  ),
  implementDescription(
    describeClaim,
    (input: typeof claimCompensation.input.Type) =>
      `Claim compensation from SBB for the late journey of ticket ${input.ticket}, from ${whose(input.account)}; SBB sets the amount`
  ),
  implementDescription(
    describeLostProperty,
    (input: typeof reportLostProperty.input.Type) =>
      `Report to SBB's lost property, from ${whose(input.account)}: ${input.item}, lost ${input.where} at ${input.when}`
  ),
  implementDescription(
    describeCheckIn,
    (input: typeof easyRideCheckIn.input.Type) =>
      `Check in with EasyRide on ${whose(input.account)}; SBB bills the trip's fare afterwards`
  ),
];

export const functions = [
  refuse(listTickets),
  refuse(ticketDocument),
  refuse(listTravelcards),
  refuse(listOffers),
  refuse(quoteTicket),
  buyTicketLive,
  refuse(quoteRefund),
  refundTicketLive,
  refuse(easyRideTrips),
  refuse(easyRideStatus),
  easyRideCheckInLive,
  refuse(easyRideCheckOut),
  refuse(getProfile),
  refuse(listTravellers),
  refuse(listPaymentMethods),
  refuse(listFavourites),
  refuse(quoteParking),
  buyParkingLive,
  claimCompensationLive,
  reportLostPropertyLive,
  // The events hand back what they were raised with. Nothing in this worker raises them without a
  // signed-in SBB session.
  implement(onTicketBought, (event) => Effect.succeed(event)),
  implement(onTravelcardExpiring, (event) => Effect.succeed(event)),
  implement(onJourneyDisrupted, (event) => Effect.succeed(event)),
  implement(presentTicket, () =>
    Effect.gen(function* presentHandler() {
      const log = yield* EvlogLogger;
      log.set({ sbb: { not_possible: presentTicket.id } });
      return yield* new NotPossible(
        IMPOSSIBLE.get(presentTicket.id) ?? {
          capability: presentTicket.id,
          reason: "no reason recorded",
        }
      );
    })
  ),
  ...descriptions,
] as const;
