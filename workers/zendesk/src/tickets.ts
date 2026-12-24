// Tickets as they are read: the list, and one ticket.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { getTicket, listTickets } from "./contracts.ts";
import { ticketPage } from "./paging.ts";
import { OneTicket, ticketOf, ticketAt } from "./raw.ts";
import { service } from "./service.ts";

export const listTicketsLive = implement(listTickets, (input) =>
  Effect.gen(function* listTicketsHandler() {
    const log = yield* EvlogLogger;
    const page = yield* ticketPage({
      ...input,
      path: "/api/v2/tickets.json",
      sort: input.sort ?? "-updated_at",
    });
    log.set({ zendesk: { tickets: page.tickets.length } });
    return page;
  })
);

export const getTicketLive = implement(getTicket, ({ account, id }) =>
  Effect.gen(function* getTicketHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { ticket: id } });
    const { ticket } = yield* service
      .send({ account, method: "GET", ...ticketAt(id) })
      .pipe(service.as(OneTicket));
    return ticketOf(ticket);
  })
);
