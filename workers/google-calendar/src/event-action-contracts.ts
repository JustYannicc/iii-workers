// What is done to an event as a whole: answer its invitation, delete it, move it, or make one from
// a sentence.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import {
  account,
  calendarId,
  EventCancelled,
  Failure,
  NotInvited,
  SendUpdates,
} from "./common.ts";
import { CalendarId, Event } from "./shapes.ts";

const eventId = Id.annotate({ description: "The event's id." });

export const respond = defineFunction({
  ...writes,
  description:
    "Answers an invitation in a Google Calendar as the guest whose calendar it is (the account's own unless calendar_id names another): accepted, declined or tentative, with an optional note to the organizer. The other guests and their answers stay as they are. An occurrence's id answers that occurrence; its recurring_event_id answers the whole series.",
  error: Schema.Union([Failure, NotInvited, EventCancelled]),
  id: "google-calendar::events::respond",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    comment: Schema.optionalKey(
      Schema.String.annotate({ description: "A note to the organizer." })
    ),
    id: eventId,
    response: Schema.Literals(["accepted", "declined", "tentative"]),
    send_updates: SendUpdates,
  }),
  output: Event,
});

export const deleteEvent = defineFunction({
  ...writes,
  description:
    "Deletes an event from a Google Calendar; for a repeating event, every occurrence, for an occurrence's id, that one. Guests see it cancelled.",
  error: Failure,
  id: "google-calendar::events::delete",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    id: eventId,
    send_updates: SendUpdates,
  }),
  output: Schema.Struct({ deleted: Schema.String }),
});

export const moveEvent = defineFunction({
  ...writes,
  description:
    "Moves an event to another calendar of the account, which becomes its organizer.",
  error: Failure,
  id: "google-calendar::events::move",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    destination: CalendarId.annotate({
      description: "The calendar it moves to.",
    }),
    id: eventId,
    send_updates: SendUpdates,
  }),
  output: Event,
});

export const quickAdd = defineFunction({
  ...writes,
  description:
    'Creates an event from a sentence, as Google Calendar\'s quick add reads it, such as "Lunch with Ada tomorrow 12:30".',
  error: Failure,
  id: "google-calendar::events::quick-add",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    send_updates: SendUpdates,
    text: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Event,
});
