// What is done to an event as a whole and runs without asking, because nobody but the person is on
// it: deleted, moved between their own calendars, copied.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { RunFailure } from "./asks.ts";
import { account, BadTimes, calendarId, EventCancelled } from "./common.ts";
import { CalendarId, Event, EventTime, TimeZone } from "./shapes.ts";

const eventId = Id.annotate({ description: "The event's id." });

export const deleteEvent = defineFunction({
  ...writes,
  description:
    "Deletes an event nobody but the person is on from a Google Calendar; for a repeating event, every occurrence, for an occurrence's id, that one. Google Calendar's bin keeps it for 30 days, where the person can restore it. An event with guests or someone else's, a repeating one with dates changed one by one, and one Google made from a mail or a contact fail with AsksFirst, deleting nothing: google-calendar::events::delete-any does those, once the person approved it.",
  error: Schema.Union([RunFailure, EventCancelled]),
  id: "google-calendar::events::delete",
  input: Schema.Struct({ account, calendar_id: calendarId, id: eventId }),
  onBehalf: "nobody_else",
  output: Schema.Struct({ deleted: Schema.String }),
});

export const moveEvent = defineFunction({
  ...writes,
  description:
    "Moves an event nobody but the person is on to another calendar only they have access to, which becomes its organizer; moving it back undoes it. An event with guests or someone else's, a repeating one with dates changed one by one, and a calendar somebody else has access to fail with AsksFirst, moving nothing: google-calendar::events::move-any does those, once the person approved it.",
  error: Schema.Union([RunFailure, EventCancelled]),
  id: "google-calendar::events::move",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    destination: CalendarId.annotate({
      description: "The calendar it moves to.",
    }),
    id: eventId,
  }),
  onBehalf: "nobody_else",
  output: Event,
});

export const duplicateEvent = defineFunction({
  ...writes,
  description:
    "Makes a copy of an event nobody but the person is on, as Google Calendar's Duplicate does: the same title, place, description, repeat, colour and a new Meet link if it had one, at its own times or new ones, in its calendar or another only they have access to. A copy of a deleted event brings it back as a new one. Guests, an event whose details everyone who sees the calendar reads, a calendar everyone on the internet can see, and another calendar somebody else has access to fail with AsksFirst, making nothing: google-calendar::events::duplicate-any does those, once the person approved it.",
  error: Schema.Union([RunFailure, BadTimes]),
  id: "google-calendar::events::duplicate",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    destination: Schema.optionalKey(
      CalendarId.annotate({
        description: "The calendar the copy goes in; the same unless given.",
      })
    ),
    end: Schema.optionalKey(EventTime),
    id: Id.annotate({ description: "The event to copy." }),
    start: Schema.optionalKey(
      EventTime.annotate({
        description:
          "The copy's start; give end with it. The original's unless given.",
      })
    ),
    time_zone: Schema.optionalKey(TimeZone),
  }),
  onBehalf: "nobody_else",
  output: Event,
});
