// The handlers. What SBB's website shows a signed-in person is read there (tickets.ts, person.ts).
// Every other capability fails with NeedsAnotherRoute, naming the unavailable web or phone operation.
// Showing a ticket at inspection fails with NotPossible.
//
// What spends money or sends something in the person's name runs only on the person's approval of
// exactly that call (person-approval). While its route is not built it refuses before it asks
// anyone, so no approval is used up on a call that could not act.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { implementDescription, refusing } from "person-approval";
import { idAsShown, quotedName, quotedText } from "person-approval/line";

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
  IMPOSSIBLE,
  listFavourites,
  listOffers,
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
} from "./contracts.ts";
import {
  getProfileLive,
  listPaymentMethodsLive,
  listTravelcardsLive,
  listTravellersLive,
} from "./person.ts";
import { listTicketsLive, ticketDocumentLive } from "./tickets.ts";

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
  account === undefined
    ? "the default SBB account"
    : `SBB account ${quotedName(account)}`;
const chf = (money: { readonly amount: number }) =>
  `CHF ${money.amount.toFixed(2)}`;

// Spending and sending. Each needs a route nothing serves yet, so it refuses before it asks
// anyone (person-approval's refusing): no approval is spent on a call that cannot act. With the
// route built, its handler starts with the person's approval (requirePersonApproval, or the quote
// store's spend for a purchase or refund) and loses its contract's refuses.
const routeMissing = (contract: { readonly id: string }) => () =>
  new NeedsAnotherRoute(
    ROUTES.get(contract.id) ?? { capability: contract.id, route: "none named" }
  );

const buyTicketLive = implement(
  buyTicket,
  refusing(buyTicket, routeMissing(buyTicket))
);
const buyParkingLive = implement(
  buyParking,
  refusing(buyParking, routeMissing(buyParking))
);
const refundTicketLive = implement(
  refundTicket,
  refusing(refundTicket, routeMissing(refundTicket))
);
const claimCompensationLive = implement(
  claimCompensation,
  refusing(claimCompensation, routeMissing(claimCompensation))
);
const reportLostPropertyLive = implement(
  reportLostProperty,
  refusing(reportLostProperty, routeMissing(reportLostProperty))
);
const easyRideCheckInLive = implement(
  easyRideCheckIn,
  refusing(easyRideCheckIn, routeMissing(easyRideCheckIn))
);

// The person's own trip, ending it: it reaches nobody else, and refuses the same way.
const easyRideCheckOutLive = implement(
  easyRideCheckOut,
  refusing(easyRideCheckOut, routeMissing(easyRideCheckOut))
);

// What the person approving reads: what, from which account, for how much.
const descriptions = [
  implementDescription(
    describeTicketPurchase,
    (input: typeof buyTicket.input.Type) =>
      `Buy ${quotedName(input.product)}, ${input.class} class, ${quotedName(input.journey.from)} to ${quotedName(input.journey.to)} leaving ${quotedName(input.journey.departure)}${input.travellers.length > 0 ? `, for ${input.travellers.map(quotedName).join(", ")}` : ""}, from ${whose(input.account)}, for ${chf(input.total)}`
  ),
  implementDescription(
    describeParking,
    (input: typeof buyParking.input.Type) =>
      `Buy P+Rail parking at ${quotedName(input.station)} from ${input.from} to ${input.to} for ${quotedName(input.plate)}, from ${whose(input.account)}, for ${chf(input.total)}`
  ),
  implementDescription(
    describeRefund,
    (input: typeof refundTicket.input.Type) =>
      `Refund ticket ${idAsShown(input.ticket)} on ${whose(input.account)}: SBB pays back ${chf(input.refund)} and keeps ${chf(input.fee)}`
  ),
  implementDescription(
    describeClaim,
    (input: typeof claimCompensation.input.Type) =>
      `Claim compensation from SBB for the late journey of ticket ${idAsShown(input.ticket)}, from ${whose(input.account)}; SBB sets the amount`
  ),
  implementDescription(
    describeLostProperty,
    (input: typeof reportLostProperty.input.Type) =>
      `Report to SBB's lost property, from ${whose(input.account)}: ${quotedText(input.item)}, lost ${quotedText(input.where)} at ${quotedName(input.when)}`
  ),
  implementDescription(
    describeCheckIn,
    (input: typeof easyRideCheckIn.input.Type) =>
      `Check in with EasyRide on ${whose(input.account)}; SBB bills the trip's fare afterwards`
  ),
];

export const functions = [
  listTicketsLive,
  ticketDocumentLive,
  listTravelcardsLive,
  refuse(listOffers),
  refuse(quoteTicket),
  buyTicketLive,
  refuse(quoteRefund),
  refundTicketLive,
  refuse(easyRideTrips),
  refuse(easyRideStatus),
  easyRideCheckInLive,
  easyRideCheckOutLive,
  getProfileLive,
  listTravellersLive,
  listPaymentMethodsLive,
  refuse(listFavourites),
  refuse(quoteParking),
  buyParkingLive,
  claimCompensationLive,
  reportLostPropertyLive,
  // The events hand back what they were raised with. The worker does not raise them yet.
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
