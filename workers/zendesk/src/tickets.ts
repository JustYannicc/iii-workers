// Tickets: the list, one ticket, opening one and changing its fields.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  createTicket,
  getTicket,
  listTickets,
  updateTicket,
} from "./contracts.ts";
import { ticketPage } from "./paging.ts";
import { OneTicket, ticketOf, ticketPath } from "./raw.ts";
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
      .send({ account, method: "GET", path: ticketPath(id) })
      .pipe(service.as(OneTicket));
    return ticketOf(ticket);
  })
);

export const createTicketLive = implement(createTicket, (input) =>
  Effect.gen(function* createTicketHandler() {
    const log = yield* EvlogLogger;
    const { ticket } = yield* service
      .send({
        account: input.account,
        body: {
          ticket: given({
            assignee_id: input.assignee_id,
            comment: given({ body: input.body, public: input.public }),
            custom_fields: input.custom_fields,
            group_id: input.group_id,
            priority: input.priority,
            // An id names a user Zendesk has; an email address finds or adds one.
            ...(typeof input.requester === "number"
              ? { requester_id: input.requester }
              : { requester: input.requester }),
            status: input.status,
            subject: input.subject,
            tags: input.tags,
            type: input.type,
          }),
        },
        method: "POST",
        path: "/api/v2/tickets.json",
      })
      .pipe(service.as(OneTicket));
    log.set({ zendesk: { ticket: ticket.id } });
    return ticketOf(ticket);
  })
);

export const updateTicketLive = implement(updateTicket, (input) =>
  Effect.gen(function* updateTicketHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { ticket: input.id } });
    const { ticket } = yield* service
      .send({
        account: input.account,
        body: {
          ticket: given({
            additional_tags: input.add_tags,
            assignee_id: input.assignee_id,
            custom_fields: input.custom_fields,
            due_at: input.due_at,
            group_id: input.group_id,
            priority: input.priority,
            remove_tags: input.remove_tags,
            status: input.status,
            subject: input.subject,
            type: input.type,
            ...(input.updated_at === undefined
              ? {}
              : { safe_update: true, updated_stamp: input.updated_at }),
          }),
        },
        method: "PUT",
        path: ticketPath(input.id),
      })
      .pipe(service.as(OneTicket));
    return ticketOf(ticket);
  })
);
