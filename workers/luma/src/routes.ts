// The handlers of what neither Luma's API nor its MCP server offers: each fails with
// NeedsAnotherRoute, saying why and naming the route planned, and sends nothing. The wide event
// names the capability.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { approvedByPerson } from "./approval.ts";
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
} from "./contracts.ts";

/** Luma's own pages, driven as the person through the shared web-sessions route. */
const PAGES =
  "Luma's own pages at luma.com, signed in as the person, through the shared web-sessions route that connect holds the sign-in for; the function's contract stays as it is";

const GUEST =
  "Luma's API belongs to a calendar's hosts and acts for the calendar; nothing in it acts as a guest of someone else's event, and Luma's MCP server does not either.";

const refuse = <I, O, E>(
  contract: FunctionSpec<I, O, E | NeedsAnotherRoute>,
  capability: string,
  reason: string,
  route = PAGES
) =>
  implement(contract, () =>
    Effect.gen(function* refused() {
      (yield* EvlogLogger).set({ not_offered: capability });
      return yield* new NeedsAnotherRoute({ capability, reason, route });
    })
  );

export const registrationFormLive = refuse(
  registrationForm,
  "Reading an event's registration form",
  `${GUEST} Luma's API shows the questions only to the event's own calendar.`,
  `${PAGES}. For an event the person manages, Luma's MCP server already shows its questions and ticket types`
);

export const registerLive = refuse(register, "Registering for an event", GUEST);

export const quoteLive = refuse(
  quote,
  "Pricing a ticket",
  `${GUEST} Only Luma's own checkout shows what a ticket costs the person.`
);

// Buying first asks whether a person allowed this very purchase (approval.ts): a call the gate
// only holds, one it never held, and one outside an agent's turn are refused with
// NotThroughApproval, and so is every call today, since stock approval-gate records no decision.
// A purchase that passes would still need Luma's checkout page, so it then refuses with
// NeedsAnotherRoute. Nothing is sent either way.
export const buyLive = implement(buy, (input) =>
  Effect.gen(function* buying() {
    const log = yield* EvlogLogger;
    log.set({ luma: { event: input.event_id, quote: input.quote } });
    yield* approvedByPerson(buy.id, input);
    log.set({ not_offered: "Buying a ticket" });
    return yield* new NeedsAnotherRoute({
      capability: "Buying a ticket",
      reason: `${GUEST} Paying happens only in Luma's own checkout; the API can only refund.`,
      route: `${PAGES}, buying a quote from luma::registration::quote once a person allowed that very call`,
    });
  })
);

export const cancelRegistrationLive = refuse(
  cancelRegistration,
  "Cancelling a registration",
  GUEST
);

export const myTicketLive = refuse(
  myTicket,
  "Reading one's own ticket",
  `${GUEST} A host of the event sees the guest through Luma's MCP server.`
);

export const followLive = refuse(
  follow,
  "Subscribing to a calendar",
  `${GUEST} luma::watch::add tells of a calendar's new events without subscribing.`
);

export const unfollowLive = refuse(
  unfollow,
  "Unsubscribing from a calendar",
  GUEST
);

export const invitationsLive = refuse(
  invitations,
  "Listing invitations",
  `${GUEST} The person's own calendar feed leaves out invitations not answered.`
);

export const checkInLive = refuse(
  checkIn,
  "Checking a guest in",
  "Luma's API and MCP server read check-ins but have no way to make one; its check-in page is the only way.",
  `${PAGES}: the event's check-in page, as a host with check-in access`
);

export const accountSettingsLive = implement(accountSettings, ({ what }) =>
  Effect.gen(function* notPossible() {
    (yield* EvlogLogger).set({ not_possible: what });
    return yield* new NotPossible({
      capability: `Changing the account's ${what === "delete" ? "existence" : what}`,
      reason:
        "it changes or hands over the Luma account itself, which only the person does, in Luma's settings (luma.com/settings).",
    });
  })
);
