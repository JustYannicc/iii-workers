// The account's tickets, the last to change first, a page at a time, each read by itself: an odd
// one holds no other back.
// https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#list-tickets
//
// Not the incremental export, which is made for this: Zendesk lets only admins call it, no
// third-party integration, and everybody's exports share ten requests a minute.
import { Clock, Effect, Option, Schema } from "effect";

import { TicketStatus } from "./event-contracts.ts";
import { Meta, nextOf, pageQuery } from "./paging.ts";
import { service } from "./service.ts";
import { answeredAt, UtcTime } from "./zendesk-time.ts";

/** How many tickets a check asks for, and how many a page when there is more to read. */
export const FIRST = 25;
export const PAGE = 100;
/** How many are asked for next to where a page failed however small it was. */
export const FEW = 5;
const SIZES = [PAGE, FIRST, FEW, 1];
// How long smaller pages are tried for one that fails: with the request that may still begin then,
// and the one that asks whether the list answers at all, well within a look's two minutes.
const TRYING_MS = 50_000;

/** A field that is left out when it cannot be read, never the ticket with it. */
const ifReadable = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(
    Schema.UndefinedOr(schema).pipe(
      Schema.catchDecoding(() => Effect.succeedSome(undefined))
    )
  );

/** An item of a list, undefined when it cannot be read. */
const ifReadableIn = <S extends Schema.Top>(schema: S) =>
  Schema.UndefinedOr(schema).pipe(
    Schema.catchDecoding(() => Effect.succeedSome(undefined))
  );

const TicketId = Schema.Int.check(Schema.isGreaterThan(0));
const Metrics = Schema.Struct({ status_updated_at: ifReadable(UtcTime) });

const ticketIn = Schema.decodeUnknownOption(
  Schema.Struct({
    created_at: ifReadable(UtcTime),
    id: TicketId,
    metric_set: ifReadable(Metrics),
    // One of the six, or the ticket is named as unreadable: no text of anybody's gets through here.
    status: TicketStatus,
    updated_at: UtcTime,
  })
);
const Beside = Schema.Struct({ ...Metrics.fields, ticket_id: TicketId });
// What is left to go by of a ticket that cannot be read whole.
const tracesIn = Schema.decodeUnknownOption(
  Schema.Struct({ id: ifReadable(TicketId), updated_at: ifReadable(UtcTime) })
);

const Page = Schema.Struct({
  meta: Meta,
  metric_sets: ifReadable(Schema.Array(ifReadableIn(Beside))),
  tickets: Schema.Array(Schema.Unknown),
});

/** A ticket as far as its event needs it. */
export interface Listed {
  /** When it last changed. */
  readonly at: string;
  readonly created: string | undefined;
  readonly id: number;
  /** When its status last changed; undefined when Zendesk did not say. */
  readonly moved: string | undefined;
  readonly status: typeof TicketStatus.Type;
}

/** What is known of a ticket that cannot be read. */
export interface Unreadable {
  readonly at: string | undefined;
  readonly id: number | undefined;
}

/** Zendesk listed the tickets otherwise than asked: read on, that would hide what changed. */
export class NotInOrder extends Schema.TaggedError<NotInOrder>()("NotInOrder", {
  message: Schema.String,
}) {}

/** One page of tickets, as asked: at most `size`, from the start or after another page. */
const ask = (account: string, size: number, after: string | undefined) =>
  Effect.gen(function* askForPage() {
    const { body, headers } = yield* service.sendWithHeaders({
      account,
      method: "GET",
      path: "/api/v2/tickets.json",
      query: {
        ...pageQuery(size, after),
        include: "metric_sets",
        sort: "-updated_at",
      },
    });
    const page = yield* Effect.succeed(body).pipe(service.as(Page));
    // Zendesk's own documentation puts what comes beside a list under its name; both ways are read.
    const metrics = new Map(
      (page.metric_sets ?? []).map((each) => [
        each?.ticket_id,
        each?.status_updated_at,
      ])
    );
    const tickets: Listed[] = [];
    const unreadable: Unreadable[] = [];
    const times: string[] = [];
    for (const raw of page.tickets) {
      const { id, updated_at } = Option.getOrElse(tracesIn(raw), () => ({
        id: undefined,
        updated_at: undefined,
      }));
      if (updated_at !== undefined) {
        times.push(updated_at);
      }
      const ticket = Option.getOrUndefined(ticketIn(raw));
      if (ticket === undefined) {
        unreadable.push({ at: updated_at, id });
        continue;
      }
      tickets.push({
        at: ticket.updated_at,
        created: ticket.created_at,
        id: ticket.id,
        moved: ticket.metric_set?.status_updated_at ?? metrics.get(ticket.id),
        status: ticket.status,
      });
    }
    const last = times.at(-1);
    if (last !== undefined && (times[0] ?? last) < last) {
      return yield* new NotInOrder({
        message: "Zendesk did not list the tickets by when they changed",
      });
    }
    return {
      answered: answeredAt(headers),
      /** When the last of the page changed: the page goes back that far. */
      last,
      next: nextOf(page.meta),
      tickets,
      unreadable,
    };
  });

interface Failed {
  readonly _tag: string;
  readonly retry_after?: number | undefined;
  readonly status?: number;
}
/** The sign-in, the person's rights, Zendesk's limit: never one page's own. */
const OF_THE_ACCOUNT: ReadonlySet<number> = new Set([401, 403, 429]);

/** Whether a failure can be one page's own. A wait Zendesk asks for never is. */
export const mayBeOfOnePage = ({ _tag, retry_after, status = 0 }: Failed) =>
  _tag === "ServiceRefused"
    ? retry_after === undefined && !OF_THE_ACCOUNT.has(status)
    : [
        "AnswerTooLarge",
        "NotInOrder",
        "ServiceUnavailable",
        "UnexpectedAnswer",
      ].includes(_tag);

/** The size to ask for after a page of `size` was read: a step more, up to a whole page. */
export const stepUp = (size: number) =>
  SIZES.findLast((each) => each > size) ?? PAGE;

/**
 * One page, asked for in smaller pieces when it fails: Zendesk sends each ticket whole, so a page can
 * be too large for connect or too slow for Zendesk, and one ticket can break every page that holds
 * it, where a smaller one still reads those before it. `size` says how large the one read was.
 */
export const readPage = (account: string, largest: number, after?: string) =>
  Effect.gen(function* readInPieces() {
    const until = (yield* Clock.currentTimeMillis) + TRYING_MS;
    let size = largest;
    for (;;) {
      const read = yield* ask(account, size, after).pipe(Effect.result);
      if (read._tag === "Success") {
        return { ...read.success, size };
      }
      const asked = size;
      const smaller = SIZES.find((each) => each < asked);
      if (
        smaller === undefined ||
        !mayBeOfOnePage(read.failure) ||
        // One ticket is always in order.
        read.failure._tag === "NotInOrder" ||
        (yield* Clock.currentTimeMillis) >= until
      ) {
        return yield* read.failure;
      }
      size = smaller;
    }
  });
export type TicketsPage = Effect.Success<ReturnType<typeof readPage>>;
