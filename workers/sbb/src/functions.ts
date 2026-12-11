// The handlers. SBB offers a customer no API for their own account, so each capability fails with
// NeedsAnotherRoute, naming the route it needs: the person's signed-in SBB session, or their
// phone. Showing a ticket at inspection fails with NotPossible.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  buyParking,
  buyTicket,
  claimCompensation,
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

const refuse = <I, O, E>(contract: FunctionSpec<I, O, E | NeedsAnotherRoute>) =>
  implement(contract, () =>
    Effect.gen(function* refuseHandler() {
      const log = yield* EvlogLogger;
      log.set({ sbb: { needs_route: contract.id } });
      return yield* new NeedsAnotherRoute(
        ROUTES.get(contract.id) ?? {
          capability: contract.id,
          route: "none named",
        }
      );
    })
  );

export const functions = [
  refuse(listTickets),
  refuse(ticketDocument),
  refuse(listTravelcards),
  refuse(listOffers),
  refuse(quoteTicket),
  refuse(buyTicket),
  refuse(quoteRefund),
  refuse(refundTicket),
  refuse(easyRideTrips),
  refuse(easyRideStatus),
  refuse(easyRideCheckIn),
  refuse(easyRideCheckOut),
  refuse(getProfile),
  refuse(listTravellers),
  refuse(listPaymentMethods),
  refuse(listFavourites),
  refuse(quoteParking),
  refuse(buyParking),
  refuse(claimCompensation),
  refuse(reportLostProperty),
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
] as const;
