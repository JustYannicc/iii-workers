// What the person's pages on luma.com say, read without changing anything: what an event offers
// before registering (as a visitor when no sign-in is named), their own registration, their
// invitations.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  invitations,
  myTicket,
  registrationForm,
  UnexpectedPage,
} from "./contracts.ts";
import { eventPage, formSteps, invitationSteps, ticketSteps } from "./pages.ts";
import { parse, runOn, Said, said, who } from "./run.ts";

const FormRead = Schema.Struct({
  cta: Schema.optionalKey(Schema.Struct({ label: Said })),
  event: Schema.optionalKey(Schema.Struct({ name: Said })),
  open: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Said }))),
  tickets: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Said, price: Said }))
  ),
});
const TicketRead = Schema.Struct({
  standing: Schema.optionalKey(Schema.Struct({ text: Said })),
});
const InvitationsRead = Schema.Struct({
  invitations: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Said, url: Said }))
  ),
});

/** What an event's page offers before registering: its name, its button, its ticket types. */
export const readForm = (
  as: { readonly account?: string } | { readonly guest: true },
  eventId: string
) =>
  Effect.gen(function* reading() {
    const { results } = yield* runOn({
      ...as,
      intent: "read",
      steps: formSteps(eventId),
    });
    const read = yield* parse(
      FormRead,
      "the event's registration card"
    )(results);
    const event = said(read.event?.name);
    const action = said(read.cta?.label);
    if (event === null || action === null) {
      return yield* new UnexpectedPage({
        what: "the event's title or its registration button",
      });
    }
    const open = new Set((read.open ?? []).map((t) => said(t.name)));
    return {
      action,
      event,
      ticket_types: (read.tickets ?? []).flatMap((ticket) => {
        const name = said(ticket.name);
        return name === null
          ? []
          : [{ available: open.has(name), name, price: said(ticket.price) }];
      }),
    };
  });

export const registrationFormLive = implement(
  registrationForm,
  ({ account, event_id }) =>
    Effect.gen(function* reading() {
      (yield* EvlogLogger).set({ luma: { event: event_id } });
      return yield* readForm(
        account === undefined ? { guest: true } : { account },
        event_id
      );
    })
);

export const myTicketLive = implement(myTicket, ({ account, event_id }) =>
  Effect.gen(function* reading() {
    (yield* EvlogLogger).set({ luma: { event: event_id } });
    const { results } = yield* runOn({
      ...who(account),
      intent: "read",
      steps: ticketSteps(event_id),
    });
    const read = yield* parse(TicketRead, "the person's registration")(results);
    return {
      event_id,
      shown_at: `https://luma.com${eventPage(event_id)}`,
      status: said(read.standing?.text),
    };
  })
);

export const invitationsLive = implement(invitations, ({ account }) =>
  Effect.gen(function* reading() {
    const { results } = yield* runOn({
      ...who(account),
      intent: "read",
      steps: invitationSteps,
    });
    const read = yield* parse(InvitationsRead, "the invitations")(results);
    const found = (read.invitations ?? []).flatMap((item) => {
      const name = said(item.name);
      const url = said(item.url);
      return name === null
        ? []
        : [
            {
              name,
              url: url === null ? null : new URL(url, "https://luma.com").href,
            },
          ];
    });
    (yield* EvlogLogger).set({ luma: { invitations: found.length } });
    return { invitations: found };
  })
);
