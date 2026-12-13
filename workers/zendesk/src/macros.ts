import { given } from "connect/service";
// Macros: the canned replies and actions an agent applies to a ticket.
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { applyMacro, listMacros } from "./contracts.ts";
import { listAll } from "./paging.ts";
import { maybe, OneTicket, ticketOf, ticketAt } from "./raw.ts";
import { service } from "./service.ts";

const MacrosPage = Schema.Struct({
  macros: Schema.Array(
    Schema.Struct({
      description: maybe(Schema.String),
      id: Schema.Int,
      title: Schema.String,
    })
  ),
  next_page: maybe(Schema.String),
});

export const listMacrosLive = implement(listMacros, ({ account }) =>
  Effect.gen(function* listMacrosHandler() {
    const log = yield* EvlogLogger;
    const { complete, items } = yield* listAll(
      { account, path: "/api/v2/macros/active.json" },
      MacrosPage,
      (page) => page.macros
    );
    log.set({ zendesk: { macros: items.length } });
    return {
      complete,
      macros: items.map((raw) => ({
        description: raw.description === "" ? null : (raw.description ?? null),
        id: raw.id,
        title: raw.title,
      })),
    };
  })
);

// What a macro can change on a ticket, as Zendesk shows the ticket after it. Everything else on
// that ticket (ids, times, the requester) is left as it is.
const CHANGEABLE = [
  "assignee_id",
  "brand_id",
  "collaborator_ids",
  "custom_fields",
  "custom_status_id",
  // Who the macro copies in (CCs).
  "email_cc_ids",
  // Zendesk's other name for custom_fields, which its examples of applied macros use.
  "fields",
  "follower_ids",
  "group_id",
  "priority",
  "status",
  "subject",
  "tags",
  "ticket_form_id",
  "type",
] as const;

const Fields = Schema.Record(Schema.String, Schema.Unknown);
const Applied = Schema.Struct({
  result: Schema.Struct({ comment: maybe(Fields), ticket: Fields }),
});

// A macro's comment, in the form Zendesk takes it back: formatted when the macro is, with the
// files the macro attaches.
const commentOf = (comment: unknown) => {
  if (!Predicate.isObject(comment)) {
    return null;
  }
  const html = Reflect.get(comment, "html_body");
  const plain = Reflect.get(comment, "body");
  const visible = Reflect.get(comment, "public");
  const uploads: unknown = Reflect.get(comment, "uploads");
  let text: { html_body: string } | { body: string } | null = null;
  if (typeof html === "string" && html !== "") {
    text = { html_body: html };
  } else if (typeof plain === "string" && plain !== "") {
    text = { body: plain };
  }
  const files = Array.isArray(uploads) && uploads.length > 0 ? { uploads } : {};
  // A macro that attaches files without any words is not carried: what Zendesk takes for a
  // comment with no body is unverified.
  if (text === null) {
    return null;
  }
  return {
    ...text,
    ...(Predicate.isBoolean(visible) ? { public: visible } : {}),
    ...files,
  };
};

const UpdatedAt = Schema.Struct({
  ticket: Schema.Struct({ updated_at: Schema.String }),
});

export const applyMacroLive = implement(applyMacro, (input) =>
  Effect.gen(function* applyMacroHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { macro: input.id, ticket: input.ticket_id } });
    const { account } = input;
    // Zendesk works out the ticket after the macro without saving it; this saves it, refused if
    // the ticket changed since it was read here, before the macro was worked out.
    const before = yield* service
      .send({ account, method: "GET", ...ticketAt(input.ticket_id) })
      .pipe(service.as(UpdatedAt));
    const { result } = yield* service
      .send({
        account,
        method: "GET",
        params: { ticket_id: input.ticket_id, id: input.id },
        path: `/api/v2/tickets/{ticket_id}/macros/{id}/apply.json`,
      })
      .pipe(service.as(Applied));
    const changes = Object.fromEntries(
      CHANGEABLE.filter((key) => key in result.ticket).map((key) => [
        key,
        result.ticket[key],
      ])
    );
    // Zendesk's examples put the macro's comment beside the ticket; some answers put it inside.
    const comment = commentOf(result.comment ?? result.ticket.comment);
    const { ticket } = yield* service
      .send({
        account,
        body: {
          ticket: given({
            ...changes,
            comment: comment ?? undefined,
            safe_update: true,
            updated_stamp: before.ticket.updated_at,
          }),
        },
        method: "PUT",
        ...ticketAt(input.ticket_id),
      })
      .pipe(service.as(OneTicket));
    return ticketOf(ticket);
  })
);
