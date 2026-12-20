/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes every area shares: how an event, a calendar and a guest are named in an input, and the
// events and guests that come back. Outputs keep Luma's own field names, so what a person reads in
// Luma's API docs holds here; fields not named are dropped.
import { Schema } from "effect";

import { service } from "../service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Luma function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
export const { account } = service;

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** A field Luma sends as null when it has no value, or leaves out in a shorter view. */
export const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

export const EventId = Schema.String.check(
  Schema.isPattern(/^evt-[A-Za-z0-9]+$/u)
).annotate({
  description:
    "The event's id, evt-…: from Luma's MCP server resolving its link, a list, or the end of /event/evt-… links.",
});

export const CalendarId = Schema.String.check(
  Schema.isPattern(/^cal-[A-Za-z0-9]+$/u)
).annotate({
  description:
    "A calendar's id, cal-…: from Luma's MCP server resolving the calendar's link.",
});

const DiscoverId = Schema.String.check(
  Schema.isPattern(/^discplace-[A-Za-z0-9]+$/u)
).annotate({
  description:
    "A city or community's Discover id (discplace-…) from the id parameter in its public iCal subscription link.",
});

export const PublicFeedId = Schema.Union([CalendarId, DiscoverId]);

export const GuestRef = Schema.String.check(
  Schema.isPattern(
    /^(?:gst-[A-Za-z0-9]+|g-[A-Za-z0-9]+|[A-Za-z0-9]{4,32}|[^\s@]+@[^\s@]+)$/u
  )
).annotate({
  description:
    "The guest: their id (gst-…), their ticket key or guest key (g-…, in the QR code), or their email.",
});

/** An instant, as Luma writes it: ISO 8601 in UTC. */
export const Instant = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u
  )
).annotate({
  description: "A time with its offset, such as 2026-12-20T18:00:00Z.",
});

export const Money = Schema.Struct({
  amount: Schema.Finite.annotate({
    description: "In the currency's smallest unit: cents for EUR or USD.",
  }),
  currency: Schema.String,
  is_flexible: Schema.Boolean.annotate({
    description: "The guest picks what to pay, at least the amount.",
  }),
});
export type Money = typeof Money.Type;

export const Address = Schema.Struct({
  address: Schema.String,
  city: maybe(Schema.String),
  country: maybe(Schema.String),
  full_address: maybe(Schema.String),
  google_maps_place_id: maybe(Schema.String),
  region: maybe(Schema.String),
});

export const Host = Schema.Struct({
  email: Schema.optionalKey(Schema.String),
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
});

const Count = Schema.Struct({ guests: Schema.Finite, tickets: Schema.Finite });

/**
 * An event. A public event the calendar does not manage comes back as its page shows it
 * (`access: "view"`): no meeting link, questions or counts, and the place withheld when the host
 * shows it to guests only.
 */
export const Event = Schema.Struct({
  access: Schema.optionalKey(Schema.Literals(["manage", "view"])),
  calendar_id: Schema.String,
  coordinate: maybe(
    Schema.Struct({ latitude: Schema.Finite, longitude: Schema.Finite })
  ),
  cover_url: Schema.optionalKey(Schema.String),
  description_md: Schema.optionalKey(Schema.String),
  display_price: maybe(Money).annotate({
    description: "The ticket price the event page shows; null when free.",
  }),
  end_at: Schema.String,
  geo_address_json: maybe(Address),
  guest_counts: Schema.optionalKey(
    Schema.Struct({
      approved: Count,
      checked_in: Count,
      declined: Count,
      invited: Count,
      pending_approval: Count,
      waitlist: Count,
    })
  ),
  hosts: Schema.optionalKey(Schema.Array(Host)),
  id: Schema.String,
  location_type: Schema.optionalKey(Schema.String),
  location_visibility: Schema.optionalKey(Schema.String),
  max_capacity: maybe(Schema.Finite),
  meeting_url: maybe(Schema.String),
  name: Schema.String,
  platform: Schema.optionalKey(Schema.Literals(["luma", "external"])),
  registration_open: Schema.optionalKey(Schema.Boolean),
  require_approval: Schema.optionalKey(Schema.Boolean),
  spots_remaining: maybe(Schema.Finite).annotate({
    description: "Places left; null when the event has no limit.",
  }),
  start_at: Schema.String,
  timezone: Schema.String,
  url: Schema.optionalKey(Schema.String),
  visibility: Schema.optionalKey(Schema.String),
  waitlist_status: Schema.optionalKey(Schema.Literals(["disabled", "enabled"])),
});
export type Event = typeof Event.Type;

export const ApprovalStatus = Schema.Literals([
  "approved",
  "session",
  "pending_approval",
  "invited",
  "declined",
  "waitlist",
]).annotate({
  description:
    "approved is Going; pending_approval waits for a host; waitlist waits for a place; invited has not answered; declined is Not going; session is a registration not finished (such as an unpaid checkout).",
});

export const Ticket = Schema.Struct({
  amount: Schema.Finite,
  checked_in_at: maybe(Schema.String),
  currency: maybe(Schema.String),
  event_ticket_type_id: Schema.String,
  id: Schema.String,
  is_captured: Schema.Boolean,
  name: Schema.String,
});

export const Guest = Schema.Struct({
  approval_status: ApprovalStatus,
  event_tickets: Schema.Array(Ticket),
  id: Schema.String,
  invited_at: maybe(Schema.String),
  registered_at: maybe(Schema.String),
  registration_answers: maybe(
    Schema.Array(
      Schema.Struct({
        label: Schema.String,
        question_id: Schema.String,
        question_type: Schema.String,
        value: Schema.Unknown,
      })
    )
  ),
  user_email: Schema.String,
  user_id: Schema.optionalKey(Schema.String),
  user_name: maybe(Schema.String),
});
export type Guest = typeof Guest.Type;

/** A page as Luma answers it. */
export const PageAnswer = <S extends Schema.Top>(entry: S) =>
  Schema.Struct({
    entries: Schema.Array(entry),
    has_more: Schema.Boolean,
    next_cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  });
export interface PageOf<A> {
  readonly entries: readonly A[];
  readonly has_more: boolean;
  readonly next_cursor?: string | null | undefined;
}
