/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a connected Zendesk account reports by itself: a ticket that arrived or changed. Tickets are
// other people's, so an event holds ids, times, the kind and the status only: no subject, text,
// requester, address, tag or field.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { accountRemoved } from "removed-accounts/contract";

/** Zendesk's own six; a status of the account's own is said as the category it is in. */
export const TicketStatus = Schema.Literals([
  "new",
  "open",
  "pending",
  "hold",
  "solved",
  "closed",
]);

/** `zendesk::on-ticket-changed`: one ticket that arrived or changed. */
export const TicketChanged = Schema.Struct({
  account: Schema.String.annotate({
    description: "The connected Zendesk account that sees it.",
  }),
  at: Schema.String.annotate({
    description:
      "When the ticket last changed, by Zendesk's clock (RFC 3339, UTC, to the second).",
  }),
  event_id: Schema.String.annotate({
    description:
      "The same for the same change: one can come twice, so act once per event_id. The account, the ticket and when it changed, which only grows.",
  }),
  kind: Schema.Literals([
    "created",
    "solved",
    "closed",
    "reopened",
    "changed",
  ]).annotate({
    description:
      "created: it arrived. solved, closed: its status became that. reopened: the worker had seen it solved, and it no longer is. changed: anything else, such as a comment, another assignee or another open status, and a change of status Zendesk did not date.",
  }),
  status: TicketStatus.annotate({
    description:
      "Its status now: new, open, pending, hold, solved or closed. For a status of the account's own, the category it is in.",
  }),
  ticket_id: Schema.Int.annotate({ description: "The ticket's id." }),
});
export type TicketChanged = typeof TicketChanged.Type;

// An event of iii's kind: only this worker calls it, others observe it. Zendesk's webhooks need an
// address Zendesk can reach, so the worker asks, while something observes.
export const ticketChanged = defineFunction({
  description:
    "Called by zendesk once per ticket that arrives or changes in a connected Zendesk account, as far as its person may see the ticket. Observe it and filter on input.kind, input.status and input.account. Only zendesk calls it. Read it with `zendesk::tickets::get` { id: ticket_id, account }.",
  id: "zendesk::on-ticket-changed",
  input: TicketChanged,
  output: TicketChanged,
  private: true,
});

/** Deletes what the worker keeps about removed accounts. */
export const onAccountRemoved = accountRemoved("zendesk");
