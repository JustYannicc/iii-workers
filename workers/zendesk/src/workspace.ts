// What an agent works from: who they are, search, views, people and fields.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  getMe,
  getUser,
  listTicketFields,
  listViews,
  search,
  viewTickets,
} from "./contracts.ts";
import { listAll, sizeOf, ticketPage } from "./paging.ts";
import { linkOf, maybe, OneUser, userOf } from "./raw.ts";
import { service } from "./service.ts";

export const getMeLive = implement(getMe, ({ account }) =>
  service.send({ account, method: "GET", path: "/api/v2/users/me.json" }).pipe(
    service.as(OneUser),
    Effect.map(({ user }) => userOf(user))
  )
);

export const getUserLive = implement(getUser, ({ account, id }) =>
  Effect.gen(function* getUserHandler() {
    const log = yield* EvlogLogger;
    log.set({ zendesk: { user: id } });
    const { user } = yield* service
      .send({
        account,
        method: "GET",
        params: { id },
        path: "/api/v2/users/{id}.json",
      })
      .pipe(service.as(OneUser));
    return userOf(user);
  })
);

const RawResult = Schema.Struct({
  created_at: maybe(Schema.String),
  id: Schema.Int,
  name: maybe(Schema.String),
  result_type: Schema.String,
  status: maybe(Schema.String),
  subject: maybe(Schema.String),
  updated_at: maybe(Schema.String),
  url: maybe(Schema.String),
});

const Found = Schema.Struct({
  count: Schema.Int,
  next_page: maybe(Schema.String),
  results: Schema.Array(RawResult),
});

// Zendesk's search gives at most this many results across all pages, and refuses a page past it.
const MOST_RESULTS = 1000;

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searchHandler() {
    const log = yield* EvlogLogger;
    const size = yield* sizeOf(input.size);
    const page = input.page ?? 1;
    const found = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: "/api/v2/search.json",
        query: {
          page,
          per_page: size,
          query: input.query,
          sort_by: input.sort_by,
          sort_order: input.sort_order,
        },
      })
      .pipe(service.as(Found));
    // The words searched for stay off the event: they may name a customer.
    log.set({ zendesk: { count: found.count, results: found.results.length } });
    const more =
      typeof found.next_page === "string" &&
      found.next_page !== "" &&
      page * size < MOST_RESULTS;
    return {
      count: found.count,
      next_page: more ? page + 1 : null,
      results: found.results.map((raw) => ({
        created_at: raw.created_at ?? null,
        id: raw.id,
        link: raw.result_type === "ticket" ? linkOf(raw.url, raw.id) : null,
        status: raw.status ?? null,
        title: raw.subject ?? raw.name ?? "",
        type: raw.result_type,
        updated_at: raw.updated_at ?? null,
      })),
    };
  })
);

const ViewsPage = Schema.Struct({
  next_page: maybe(Schema.String),
  views: Schema.Array(
    Schema.Struct({
      id: Schema.Int,
      restriction: maybe(Schema.Struct({ type: Schema.String })),
      title: Schema.String,
    })
  ),
});

export const listViewsLive = implement(listViews, ({ account }) =>
  Effect.gen(function* listViewsHandler() {
    const log = yield* EvlogLogger;
    const { complete, items } = yield* listAll(
      { account, path: "/api/v2/views/active.json" },
      ViewsPage,
      (page) => page.views
    );
    log.set({ zendesk: { views: items.length } });
    return {
      complete,
      views: items.map((raw) => ({
        id: raw.id,
        personal: raw.restriction?.type === "User",
        title: raw.title,
      })),
    };
  })
);

export const viewTicketsLive = implement(viewTickets, (input) =>
  Effect.gen(function* viewTicketsHandler() {
    const log = yield* EvlogLogger;
    const page = yield* ticketPage({
      ...input,
      params: { id: input.id },
      path: `/api/v2/views/{id}/tickets.json`,
    });
    log.set({ zendesk: { tickets: page.tickets.length, view: input.id } });
    return page;
  })
);

const FieldsPage = Schema.Struct({
  next_page: maybe(Schema.String),
  ticket_fields: Schema.Array(
    Schema.Struct({
      active: Schema.Boolean,
      custom_field_options: maybe(
        Schema.Array(
          Schema.Struct({ name: Schema.String, value: Schema.String })
        )
      ),
      description: maybe(Schema.String),
      id: Schema.Int,
      removable: maybe(Schema.Boolean),
      // Zendesk's own drop-downs (priority, type) keep their choices here.
      system_field_options: maybe(
        Schema.Array(
          Schema.Struct({ name: Schema.String, value: Schema.String })
        )
      ),
      required: maybe(Schema.Boolean),
      title: Schema.String,
      type: Schema.String,
    })
  ),
});

export const listTicketFieldsLive = implement(listTicketFields, ({ account }) =>
  Effect.gen(function* listTicketFieldsHandler() {
    const log = yield* EvlogLogger;
    const { complete, items } = yield* listAll(
      { account, path: "/api/v2/ticket_fields.json" },
      FieldsPage,
      (page) => page.ticket_fields
    );
    log.set({ zendesk: { fields: items.length } });
    return {
      complete,
      fields: items.map((raw) => ({
        active: raw.active,
        description: raw.description ?? "",
        id: raw.id,
        options: [
          ...(raw.custom_field_options ?? []),
          ...(raw.system_field_options ?? []),
        ].map(({ name, value }) => ({
          name,
          value,
        })),
        required: raw.required ?? false,
        // Zendesk's own fields cannot be removed; custom ones can.
        system: raw.removable === false,
        title: raw.title,
        type: raw.type,
      })),
    };
  })
);
