// Zendesk's two ways of paging, read once here: by cursor for tickets and comments, which can run
// to any length, and by page number for an account's configuration (views, fields, macros), which
// is read whole.
import { Effect, Schema } from "effect";

import type { exactly } from "./held.ts";
import { maybe, RawTicket, summaryOf } from "./raw.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

/** Where a cursor-paged list says whether there is more, beside its items. */
export const Meta = Schema.optionalKey(
  Schema.Struct({
    after_cursor: maybe(Schema.String),
    has_more: Schema.optionalKey(Schema.Boolean),
  })
);

/** The cursor of the next page, or null on the last one. */
export const nextOf = (meta: typeof Meta.Type | undefined): string | null =>
  meta?.has_more === true && typeof meta.after_cursor === "string"
    ? meta.after_cursor
    : null;

/** How many a page holds: what the caller asked for, else the pageSize setting. */
export const sizeOf = (size: number | undefined) =>
  settings.get.pipe(Effect.map(({ pageSize }) => size ?? pageSize));

/** Cursor paging as Zendesk spells it in the query. */
export const pageQuery = (size: number, cursor: string | undefined) => ({
  "page[after]": cursor,
  "page[size]": size,
});

const TicketsPage = Schema.Struct({
  meta: Meta,
  tickets: Schema.Array(RawTicket),
});

/** One page of tickets from a list that pages by cursor: all tickets, or a view's. */
export const ticketPage = (input: {
  readonly account?: string | undefined;
  readonly path: string;
  readonly params?: Readonly<Record<string, number>> | undefined;
  readonly size?: number | undefined;
  readonly cursor?: string | undefined;
  readonly sort?: string | undefined;
}) =>
  Effect.gen(function* ticketPageOf() {
    const size = yield* sizeOf(input.size);
    const found = yield* service
      .send({
        account: input.account,
        method: "GET",
        params: input.params,
        path: input.path,
        query: { ...pageQuery(size, input.cursor), sort: input.sort },
      })
      .pipe(service.as(TicketsPage));
    return {
      next: nextOf(found.meta),
      tickets: found.tickets.map(summaryOf),
    };
  });

// An account's configuration runs to tens or hundreds of entries; past this many pages of 100 the
// list is returned with complete: false rather than read on.
const MOST_PAGES = 20;

/**
 * Every entry of a list Zendesk pages by number, 100 at a time: `page` reads one answer, whose
 * `next_page` says whether there is more, and `items` takes the entries out of it.
 */
export const listAll = <P extends { readonly next_page?: string | null }, A>(
  input: {
    readonly account?: string | undefined;
    readonly params?: Readonly<Record<string, number>>;
    readonly path: string;
    readonly query?: Readonly<Record<string, string>>;
    /** How each page is asked for: `exactly` where a change is held to what it says. */
    readonly send?: typeof exactly;
  },
  page: Schema.Codec<P, unknown>,
  items: (answer: P) => readonly A[]
) =>
  Effect.gen(function* listAllOf() {
    const { send = service.send } = input;
    const all: A[] = [];
    for (let number = 1; number <= MOST_PAGES; number += 1) {
      const found = yield* send({
        account: input.account,
        method: "GET",
        params: input.params,
        path: input.path,
        query: { ...input.query, page: number, per_page: 100 },
      }).pipe(service.as(page));
      all.push(...items(found));
      if (typeof found.next_page !== "string" || found.next_page === "") {
        return { complete: true, items: all };
      }
    }
    return { complete: false, items: all };
  });
