// What is done to an event as a whole and runs without asking, because it has no
// guests: deleted, moved between calendars only the person has access to, copied.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { RunFailure } from "./asks.ts";
import {
  account,
  BadTimes,
  calendarId,
  NotThatEvent,
  version,
} from "./common.ts";
import { CalendarId, Event, EventTime, TimeZone } from "./shapes.ts";

const eventId = Id.annotate({ description: "The event's id." });

export const deleteEvent = defineFunction({
  title: "Delete an event",
  ...writes,
  description:
    "Deletes an event without guests from a Google Calendar that is not somebody else's primary one; for a repeating event, every occurrence, for an occurrence's id, that one. Google Calendar's bin keeps it for 30 days, where the person can restore it. An event with guests or one another calendar organizes, any in somebody else's primary calendar, a repeating one with dates changed one by one, an out of office or a working location, which others see, and one Google made from a mail or a contact fail with AsksFirst, deleting nothing: google-calendar::events::delete-any does those, once the person approved it.",
  error: Schema.Union([RunFailure, NotThatEvent]),
  id: "google-calendar::events::delete",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    id: eventId,
    version,
  }),
  keeps:
    "Google Calendar's bin keeps the event for 30 days, where the person can restore it.",
  onBehalf: "nobody_else",
  output: Schema.Struct({ deleted: Schema.String }),
});

export const moveEvent = defineFunction({
  title: "Move an event to another calendar",
  ...writes,
  description:
    "Moves an event without guests between two calendars nobody else was given access to; the second becomes its organizer, and moving it back undoes it. A label belongs to its calendar, and Google does not say whether the event keeps it: before has it, for google-calendar::events::update once it is back. An event with guests or one another calendar organizes, a repeating one with dates changed one by one, and a calendar somebody else has access to, whether it leaves it or goes there, fail with AsksFirst, moving nothing: google-calendar::events::move-any does those, once the person approved it.",
  error: Schema.Union([RunFailure, NotThatEvent]),
  id: "google-calendar::events::move",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    destination: CalendarId.annotate({
      description: "The calendar it moves to.",
    }),
    id: eventId,
    version,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Event.fields,
    before: Schema.optionalKey(
      Schema.Struct({ label_id: Schema.String }).annotate({
        description: "The label it had in the calendar it left.",
      })
    ),
  }),
});

export const duplicateEvent = defineFunction({
  title: "Copy an event",
  ...writes,
  description:
    "Makes a copy of an event without guests, as Google Calendar's Duplicate does: the same title, place, description, repeat, colour and a new Meet link if it had one, at its own times or new ones, in its calendar or another nobody else was given access to. A copy of a deleted event brings it back as a new one. Guests, an event whose details everyone who sees the calendar reads, somebody else's primary calendar, one everyone on the internet can see, and another calendar somebody else has access to fail with AsksFirst, making nothing: google-calendar::events::duplicate-any does those, once the person approved it.",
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
