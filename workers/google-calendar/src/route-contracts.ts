// What a person does in Google Calendar that its API does not do in one call, reached another way:
// copying an event, importing an .ics file, exporting a calendar as one.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import {
  account,
  BadTimes,
  calendarId,
  Failure,
  SendUpdates,
} from "./common.ts";
import { CalendarId, Event, EventTime, Instant, TimeZone } from "./shapes.ts";

export const duplicateEvent = defineFunction({
  ...writes,
  description:
    "Makes a copy of an event, as Google Calendar's Duplicate does: the same title, place, description, guests, repeat, colour and a new Meet link if it had one, at its own times or new ones, in its calendar or another.",
  error: Schema.Union([Failure, BadTimes]),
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
    send_updates: SendUpdates,
    start: Schema.optionalKey(
      EventTime.annotate({
        description:
          "The copy's start; give end with it. The original's unless given.",
      })
    ),
    time_zone: Schema.optionalKey(TimeZone),
  }),
  output: Event,
});

export const importIcs = defineFunction({
  ...writes,
  description:
    "Imports the events of an .ics file (iCalendar text) into a Google Calendar, as Google Calendar's Import does: each by its UID, so importing the same file again updates them rather than doubling them. Guests are not invited.",
  error: Failure,
  id: "google-calendar::events::import-ics",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    ics: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(2_000_000)
    ).annotate({
      description: "The file's text, BEGIN:VCALENDAR to END:VCALENDAR.",
    }),
  }),
  output: Schema.Struct({
    failed: Schema.Array(
      Schema.Struct({ reason: Schema.String, uid: Schema.String })
    ),
    imported: Schema.Array(
      Schema.Struct({ id: Schema.String, uid: Schema.String })
    ),
    unreadable: Schema.Array(
      Schema.Struct({ reason: Schema.String, uid: Schema.String })
    ).annotate({
      description:
        "Events of the file this worker could not read, such as one without a start.",
    }),
  }),
});

export const exportCalendar = defineFunction({
  ...reads,
  description:
    "Exports a Google Calendar as an .ics file (iCalendar text), as Google Calendar's Export does: every event, repeating ones once with their rules, or those between two times.",
  error: Failure,
  id: "google-calendar::calendars::export",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    from: Schema.optionalKey(Instant),
    to: Schema.optionalKey(Instant),
  }),
  output: Schema.Struct({
    events: Schema.Int,
    ics: Schema.String,
    truncated: Schema.Boolean.annotate({
      description:
        "The calendar had more than 25,000 events; narrow it with from and to.",
    }),
  }),
});
