// The host's side on Luma's official API: the two functions Luma's MCP server lacks, and the reads
// the watcher compares (a calendar's events, an event's guests, one event), which only it uses.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  addGuests,
  cancelEvent,
  describeAddGuests,
  describeCancelEvent,
  EventChanged,
  previewCancel,
} from "./contracts.ts";
import { addition, cancellation } from "./contracts/host.ts";
import { Event, Guest, PageAnswer } from "./contracts/shapes.ts";
import { service } from "./service.ts";

/** A page of a calendar's events from `after`, soonest first. */
export const eventsPage = (
  account: string,
  page: {
    readonly after: string;
    readonly cursor?: string | undefined;
    readonly limit: number;
  }
) =>
  service
    .send({
      account,
      method: "GET",
      path: "/v1/calendars/events/list",
      query: {
        after: page.after,
        pagination_cursor: page.cursor,
        pagination_limit: page.limit,
        platforms: "luma",
        sort_column: "start_at",
        sort_direction: "asc",
      },
    })
    .pipe(service.as(PageAnswer(Event)));

/** A page of an event's guests, the latest to register first. */
export const guestsPage = (
  account: string,
  page: {
    readonly event_id: string;
    readonly cursor?: string | undefined;
    readonly limit: number;
  }
) =>
  service
    .send({
      account,
      method: "GET",
      path: "/v1/events/guests/list",
      query: {
        event_id: page.event_id,
        pagination_cursor: page.cursor,
        pagination_limit: page.limit,
        sort_column: "registered_at",
        sort_direction: "desc nulls last",
      },
    })
    .pipe(service.as(PageAnswer(Guest)));

/** One event by id: the calendar's own in full, anyone's public one as its page shows it. */
export const readEvent = (account: string | undefined, eventId: string) =>
  service
    .send({
      account,
      method: "GET",
      path: "/v1/events/get",
      query: { event_id: eventId },
    })
    .pipe(service.as(Event));

type Field = EventChanged["fields"][number];

/** Fails with EventChanged when Luma has any of the named fields otherwise. */
const heldTo = (
  event_id: string,
  same: Readonly<Partial<Record<Field, boolean>>>
) => {
  const fields = (
    ["event_name", "start_at", "guest_count", "paid", "ticket_type"] as const
  ).filter((field) => same[field] === false);
  return fields.length === 0
    ? Effect.void
    : Effect.fail(new EventChanged({ event_id, fields }));
};

/** That the id still names the event the person read. */
const isEvent = (input: {
  readonly account?: string | undefined;
  readonly event_id: string;
  readonly event_name: string;
  readonly start_at: string;
}) =>
  readEvent(input.account, input.event_id).pipe(
    Effect.flatMap((event) =>
      heldTo(input.event_id, {
        event_name: event.name === input.event_name,
        start_at: Date.parse(event.start_at) === Date.parse(input.start_at),
      })
    )
  );

/**
 * Luma's first step of cancelling: it changes nothing, says whom it would reach, and gives the
 * token the second step takes, which lapses by itself.
 */
const askToCancel = (account: string | undefined, event_id: string) =>
  service
    .send({
      account,
      body: { event_id },
      method: "POST",
      path: "/v1/events/cancel/request",
      reads: true,
    })
    .pipe(
      service.as(
        Schema.Struct({
          cancellation_token: Schema.String,
          guest_count: Schema.Int,
          is_paid: Schema.Boolean,
        })
      )
    );

export const previewCancelLive = implement(
  previewCancel,
  ({ account, event_id }) =>
    Effect.gen(function* previewing() {
      (yield* EvlogLogger).set({ luma: { event: event_id } });
      const event = yield* readEvent(account, event_id);
      const asked = yield* askToCancel(account, event_id);
      return {
        event_id,
        event_name: event.name,
        guest_count: asked.guest_count,
        paid: asked.is_paid,
        start_at: event.start_at,
      };
    })
);

export const cancelEventLive = implement(cancelEvent, (input) =>
  Effect.gen(function* canceling() {
    yield* requirePersonApproval(cancelEvent);
    const { account, event_id, refund } = input;
    (yield* EvlogLogger).set({ luma: { event: event_id } });
    yield* isEvent(input);
    const asked = yield* askToCancel(account, event_id);
    yield* heldTo(event_id, {
      guest_count: asked.guest_count === input.guest_count,
      paid: asked.is_paid === input.paid,
    });
    // The token is Luma's confirmation step, not a credential: it is used here and never returned.
    yield* service.send({
      account,
      body: given({
        cancellation_token: asked.cancellation_token,
        event_id,
        should_refund: refund,
      }),
      method: "POST",
      path: "/v1/events/cancel",
    });
    return {
      canceled: true,
      guest_count: asked.guest_count,
      was_paid: asked.is_paid,
    };
  })
);
export const describeCancelEventLive = implementDescription(
  describeCancelEvent,
  cancellation.line
);

const Skipped = Schema.Struct({
  skipped: Schema.Array(Schema.Struct({ email: Schema.String })),
});
const TicketTypes = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String })
  ),
});

export const addGuestsLive = implement(addGuests, (input) =>
  Effect.gen(function* adding() {
    yield* requirePersonApproval(addGuests);
    const { account, event_id, guests, notify, status, ticket_type } = input;
    (yield* EvlogLogger).set({
      luma: { event: event_id, guests: guests.length },
    });
    yield* isEvent(input);
    if (ticket_type !== undefined) {
      const { entries } = yield* service
        .send({
          account,
          method: "GET",
          path: "/v1/events/ticket-types/list",
          query: { event_id, include_hidden: "true" },
        })
        .pipe(service.as(TicketTypes));
      yield* heldTo(event_id, {
        ticket_type: entries.some(
          ({ id, name }) => id === ticket_type.id && name === ticket_type.name
        ),
      });
    }
    const answer = yield* service
      .send({
        account,
        body: given({
          approval_status: status,
          event_id,
          guests,
          notify_guests: notify,
          ticket:
            ticket_type === undefined
              ? undefined
              : { event_ticket_type_id: ticket_type.id },
        }),
        method: "POST",
        path: "/v1/events/guests/add",
      })
      .pipe(service.as(Skipped));
    return { skipped: answer.skipped.map(({ email }) => email) };
  })
);
export const describeAddGuestsLive = implementDescription(
  describeAddGuests,
  addition.line
);
