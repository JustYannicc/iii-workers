// The host's side on Luma's official API: the two functions Luma's MCP server lacks, and the reads
// the watcher compares (a calendar's events, an event's guests, one event), which only it uses.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { addGuests, cancelEvent } from "./contracts.ts";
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

export const cancelEventLive = implement(
  cancelEvent,
  ({ account, event_id, refund }) =>
    Effect.gen(function* canceling() {
      (yield* EvlogLogger).set({ luma: { event: event_id } });
      const asked = yield* service
        .send({
          account,
          body: { event_id },
          method: "POST",
          path: "/v1/events/cancel/request",
        })
        .pipe(
          service.as(
            Schema.Struct({
              cancellation_token: Schema.String,
              guest_count: Schema.Finite,
              is_paid: Schema.Boolean,
            })
          )
        );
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

const Skipped = Schema.Struct({
  skipped: Schema.Array(Schema.Struct({ email: Schema.String })),
});

export const addGuestsLive = implement(
  addGuests,
  ({ account, event_id, guests, notify, status, ticket_type_id }) =>
    Effect.gen(function* adding() {
      (yield* EvlogLogger).set({
        luma: { event: event_id, guests: guests.length },
      });
      const answer = yield* service
        .send({
          account,
          body: given({
            approval_status: status,
            event_id,
            guests,
            notify_guests: notify,
            ticket:
              ticket_type_id === undefined
                ? undefined
                : { event_ticket_type_id: ticket_type_id },
          }),
          method: "POST",
          path: "/v1/events/guests/add",
        })
        .pipe(service.as(Skipped));
      return { skipped: answer.skipped.map(({ email }) => email) };
    })
);
