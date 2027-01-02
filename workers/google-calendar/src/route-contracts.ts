// What a person does in Google Calendar that its API does not do in one call: importing an .ics
// file, exporting a calendar as one.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { RunFailure } from "./asks.ts";
import {
  account,
  calendarId,
  Failure,
  SomebodyElsesPrimary,
} from "./common.ts";
import { Instant } from "./shapes.ts";

export const importIcs = defineFunction({
  title: "Import events from a file",
  ...writes,
  description:
    "Imports the events of an .ics file (iCalendar text) into a Google Calendar, as Google Calendar's Import does, without their guests, alarms and attachments; one the file marks private stays private. It never changes one: an event whose UID the calendar or its bin has already is left as it is and named in already_there, so importing the same file again doubles nothing; one Google does not say this of is in failed. Somebody else's primary calendar fails with SomebodyElsesPrimary, importing nothing: no function imports there. A calendar everyone on the internet can see fails with AsksFirst, importing nothing: google-calendar::events::create-any makes single events there, once the person approved it.",
  error: Schema.Union([RunFailure, SomebodyElsesPrimary]),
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
  onBehalf: "nobody_else",
  output: Schema.Struct({
    already_there: Schema.Array(
      Schema.Struct({
        deleted: Schema.Boolean.annotate({
          description: "It is deleted, and may still be in the calendar's bin.",
        }),
        id: Schema.String,
        uid: Schema.String,
      })
    ).annotate({
      description: "Events the calendar has already, left as they are.",
    }),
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
  title: "Export a calendar as a file",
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
