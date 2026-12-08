/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Events one at a time: read, list, create, change, move, import, answer, delete.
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
import { extras } from "./event-extras.ts";
import {
  Email,
  Event,
  EventTime,
  Instant,
  RecurrenceLine,
  TimeZone,
} from "./shapes.ts";

const eventId = Id.annotate({ description: "The event's id." });

const recurrence = Schema.optionalKey(
  Schema.Array(RecurrenceLine).check(Schema.isMaxLength(50)).annotate({
    description:
      'Make it repeat: RRULE, EXRULE, RDATE and EXDATE lines as RFC 5545 writes them, such as ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270331T000000Z", "EXDATE;TZID=Europe/Zurich:20261223T100000"]. start and end are the first occurrence.',
  })
);

const reminders = Schema.optionalKey(
  Schema.Array(
    Schema.Struct({
      method: Schema.Literals(["popup", "email"]),
      minutes: Schema.Int.check(
        Schema.isBetween({ maximum: 40_320, minimum: 0 })
      ),
    })
  )
    .check(Schema.isMaxLength(5))
    .annotate({
      description:
        "Reminders before the start, in place of the calendar's own; [] for none. The calendar's own unless given.",
    })
);

const timeZone = Schema.optionalKey(
  TimeZone.annotate({
    description:
      "The time zone local times are in, and the event's; the calendar's own unless given. A repeating event always has one.",
  })
);

const Page = Schema.Struct({
  events: Schema.Array(Event),
  next_page_token: Schema.NullOr(Schema.String).annotate({
    description:
      "Pass as page_token to read the next page; null on the last page.",
  }),
});

const paging = {
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 2500, minimum: 1 })).annotate({
      description: "Most events on one page, 250 unless given.",
    })
  ),
  page_token: Schema.optionalKey(Schema.String),
};

export const getEvent = defineFunction({
  ...reads,
  description:
    "Reads one event of a Google Calendar: when, title, place, description, guests and what each answered, the video link.",
  error: Failure,
  id: "google-calendar::events::get",
  input: Schema.Struct({ account, calendar_id: calendarId, id: Id }),
  output: Event,
});

export const createEvent = defineFunction({
  ...writes,
  description:
    "Creates an event in a Google Calendar. start and end are days (all-day; end is the day after the last day), local times in the calendar's time zone, or moments with their offset. It can repeat (recurrence rules), invite guests, add a Google Meet link and set reminders.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::events::create",
  input: Schema.Struct({
    account,
    ...extras,
    attendees: Schema.optionalKey(
      Schema.Array(Email).annotate({
        description: "Addresses of the guests to invite.",
      })
    ),
    calendar_id: calendarId,
    description: Schema.optionalKey(Schema.String),
    end: EventTime,
    id: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[a-v0-9]{5,1024}$/u)).annotate({
        description:
          "The new event's id, of the letters a to v and digits, 5 to 1024 of them. Give one to make a retry safe: Google refuses a second event with the same id (HTTP 409) rather than making it twice.",
      })
    ),
    location: Schema.optionalKey(Schema.String),
    meet: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Add a Google Meet link." })
    ),
    recurrence,
    reminders,
    send_updates: SendUpdates,
    start: EventTime,
    summary: Schema.String.annotate({ description: "The title." }),
    time_zone: timeZone,
  }),
  output: Event,
});

export const listEvents = defineFunction({
  ...reads,
  description:
    "Lists the events of one calendar of one account, a page at a time. Repeating events come once, with their recurrence rules, unless single_events asks for each occurrence. For a day's plans across every account, google-calendar::agenda is the one to call.",
  error: Failure,
  id: "google-calendar::events::list",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    from: Schema.optionalKey(
      Instant.annotate({ description: "Only events ending after this." })
    ),
    ical_uid: Schema.optionalKey(
      Schema.String.annotate({ description: "Only the event with this UID." })
    ),
    ...paging,
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only events with these words in their title, description, location or guests.",
      })
    ),
    show_deleted: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Include cancelled events.",
      })
    ),
    event_type: Schema.optionalKey(
      Schema.Literals([
        "default",
        "outOfOffice",
        "focusTime",
        "workingLocation",
        "birthday",
        "fromGmail",
      ]).annotate({
        description:
          "Only events of this kind, such as outOfOffice or workingLocation; every kind unless given.",
      })
    ),
    single_events: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Each occurrence of a repeating event on its own, sorted by start; false unless given, which gives each repeating event once with its recurrence.",
      })
    ),
    time_zone: Schema.optionalKey(
      TimeZone.annotate({
        description:
          "Write times in this time zone; the calendar's own unless given.",
      })
    ),
    to: Schema.optionalKey(
      Instant.annotate({ description: "Only events starting before this." })
    ),
    updated_since: Schema.optionalKey(
      Instant.annotate({ description: "Only events changed since this." })
    ),
  }),
  output: Page,
});

export const listInstances = defineFunction({
  ...reads,
  description:
    "Lists the occurrences of one repeating event, a page at a time: each its own event, with its id and recurring_event_id.",
  error: Failure,
  id: "google-calendar::events::instances",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    from: Schema.optionalKey(
      Instant.annotate({ description: "Only occurrences ending after this." })
    ),
    id: Id.annotate({ description: "The repeating event's id." }),
    ...paging,
    show_deleted: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Include occurrences that were cancelled.",
      })
    ),
    time_zone: Schema.optionalKey(TimeZone),
    to: Schema.optionalKey(
      Instant.annotate({
        description: "Only occurrences starting before this.",
      })
    ),
  }),
  output: Page,
});

export const updateEvent = defineFunction({
  ...writes,
  description:
    "Changes an event of a Google Calendar: only the fields given change. attendees and recurrence replace the whole list when given. On a repeating event it changes every occurrence; on an occurrence's id, that occurrence only.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::events::update",
  input: Schema.Struct({
    account,
    ...extras,
    attendees: Schema.optionalKey(
      Schema.Array(Email).annotate({
        description:
          "The guests, in place of the ones the event has; guests kept keep their answers. Leave out to keep the guests.",
      })
    ),
    busy: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "false to show the time as free.",
      })
    ),
    calendar_id: calendarId,
    description: Schema.optionalKey(Schema.String),
    end: Schema.optionalKey(EventTime),
    id: eventId,
    location: Schema.optionalKey(Schema.String),
    meet: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "true adds a Google Meet link to an event without one.",
      })
    ),
    recurrence,
    reminders,
    send_updates: SendUpdates,
    start: Schema.optionalKey(EventTime),
    summary: Schema.optionalKey(Schema.String),
    time_zone: timeZone,
  }),
  output: Event,
});

export const importEvent = defineFunction({
  ...writes,
  description:
    "Puts a copy of an event from elsewhere into a Google Calendar by its iCalendar UID, without inviting anyone: for an event that exists in another calendar or app. Importing the same UID again changes that copy.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::events::import",
  input: Schema.Struct({
    account,
    attendees: Schema.optionalKey(Schema.Array(Email)),
    calendar_id: calendarId,
    description: Schema.optionalKey(Schema.String),
    end: EventTime,
    ical_uid: Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The event's iCalendar UID, as the other calendar gave it.",
    }),
    location: Schema.optionalKey(Schema.String),
    recurrence,
    start: EventTime,
    summary: Schema.String,
    time_zone: timeZone,
  }),
  output: Event,
});
