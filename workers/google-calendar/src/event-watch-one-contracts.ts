/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// One chat follows one calendar event until it is over or cancelled: `google-calendar::event::watch`
// and its siblings. `google-calendar::events::watch` is another thing: Google's own push channel.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineWatch } from "iii-effect-adapters/watch-contract";
import { takesOnly } from "person-approval/line";

import { account, calendarId } from "./common.ts";

const Count = Schema.Int.annotate({
  description: "How many guests, the account itself left out.",
});

/** What a watch says of the event: times and counts, never its title, place, guests or calendar (a
 * shared calendar's id is an email address). */
export const EventState = Schema.Struct({
  accepted: Count,
  account: Schema.String,
  calendar_event_id: Id,
  declined: Count,
  end: Schema.NullOr(Schema.String),
  guests: Count,
  my_answer: Schema.NullOr(Schema.String).annotate({
    description:
      "What the account itself answered: needsAction, declined, tentative or accepted; null when it is no guest.",
  }),
  start: Schema.NullOr(Schema.String).annotate({
    description: "The moment it starts, or the day of an all-day event.",
  }),
  state: Schema.Literals(["coming", "over", "cancelled"]).annotate({
    description:
      "cancelled also when it was deleted or moved to another calendar, which Google does not tell apart.",
  }),
  tentative: Count,
});
export type EventState = typeof EventState.Type;

export const WatchedEvent = Schema.Struct({
  account,
  calendar_event_id: Id.annotate({
    description:
      "The event's id in its calendar. For one occurrence of a repeating event, the occurrence's own id.",
  }),
  calendar_id: calendarId,
}).annotate({
  description:
    "The watch asks the Calendar API for times, status, recurrence, last update and replies, even when agents use Google's tools. It never asks for the title or guest addresses.",
});
export type WatchedEvent = typeof WatchedEvent.Type;

export const eventWatchOne = defineWatch({
  called: "an event of a Google Calendar",
  doneWhen: "over or cancelled",
  kinds:
    "moved (to another time), guest_declined, guest_accepted, guest_tentative or guests_changed (added or removed), and at the end over or cancelled",
  prefix: "google-calendar::event",
  readWith: "google-calendar::events::get",
  snapshot: EventState,
  takesOnly,
  thing: WatchedEvent,
});

export const {
  onEvent: eventEvent,
  unwatch: unwatchEvent,
  watch: watchEvent,
  watchLook: lookAtEvents,
  watchStatus: eventWatchStatus,
} = eventWatchOne;
