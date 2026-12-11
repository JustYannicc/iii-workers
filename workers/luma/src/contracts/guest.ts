/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The guest's side that Luma's own MCP server does not do: any public calendar's upcoming events,
// from its public iCal feed, without following it and without an account. Resolving links,
// searching public events by keyword, place and date, and the person's own events are that
// server's. A feed holds what a calendar app shows (name, times, place, link), not registration or
// price.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { CalendarId, Instant, optional } from "./shapes.ts";

/** One event as a calendar feed holds it. */
export const FeedEvent = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  end_at: Schema.NullOr(Schema.String),
  event_id: Schema.NullOr(Schema.String).annotate({
    description: "The Luma event id (evt-…) when the feed names one.",
  }),
  location: Schema.NullOr(Schema.String).annotate({
    description: "The address, or the online link, as the feed gives it.",
  }),
  name: Schema.String,
  start_at: Schema.String,
  status: Schema.NullOr(Schema.String).annotate({
    description: "CONFIRMED, TENTATIVE or CANCELLED where the feed says.",
  }),
  uid: Schema.String,
  url: Schema.NullOr(Schema.String),
});
export type FeedEvent = typeof FeedEvent.Type;

/** A feed could not be read: iii's web worker is away, or Luma answered with an error or something that is not a calendar. */
export class FeedUnavailable extends Schema.TaggedError<FeedUnavailable>()(
  "FeedUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `The Luma feed could not be read: ${this.reason}`;
  }
}

export const calendarEvents = defineFunction({
  description:
    "Any public Luma calendar's upcoming events, from its public iCal feed: no account or key, and no need to follow it. Luma's MCP server lists only calendars the person manages.",
  error: FeedUnavailable,
  id: "luma::calendars::events",
  input: Schema.Struct({
    after: optional(
      Instant,
      "Only events ending after this; now unless given."
    ),
    before: optional(Instant, "Only events starting before this."),
    calendar_id: CalendarId,
  }),
  output: Schema.Struct({ events: Schema.Array(FeedEvent) }),
  readOnly: true,
});
