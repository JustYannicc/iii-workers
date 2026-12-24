/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shapes the functions take and answer: calendar ids, times, an event, a calendar. They name
// no provider; Google's own answers are read in google.ts and shaped into these.
import { Schema } from "effect";

/**
 * A calendar id as Google spells them: primary, an address such as ada@example.com (a shared
 * calendar has one too, under group.calendar.google.com), or a holiday calendar's, such as
 * en.usa#holiday@group.v.calendar.google.com. check-public: allow Google's public holiday calendar
 * No slash, and never only dots, so it stays one part of the address.
 */
export const CalendarId = Schema.String.check(
  Schema.isPattern(/^(?=.*[A-Za-z0-9])[A-Za-z0-9._@#+-]+$/u)
).annotate({
  description:
    "A calendar's id from google-calendar::calendars::list, or primary for the account's own calendar.",
});

const PARTS =
  /^(?<year>\d{4})-?(?<month>\d{2})-?(?<day>\d{2})(?:T(?<hour>\d{2}):?(?<minute>\d{2}):?(?<second>\d{2})?)?/u;
const OFFSET = /[+-](?<hours>\d{2}):(?<minutes>\d{2})$/u;

/** Whether a day and its clock exist: 2026-13-01, 2026-02-30 and 25:00 are written well and do not. */
export const isRealTime = (time: string) => {
  const {
    day,
    hour = 0,
    minute = 0,
    month,
    second = 0,
    year,
  } = PARTS.exec(time)?.groups ?? {};
  const { hours = 0, minutes = 0 } = OFFSET.exec(time)?.groups ?? {};
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return (
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day) &&
    Number(hour) < 24 &&
    Number(minute) < 60 &&
    Number(second) < 60 &&
    Number(hours) < 24 &&
    Number(minutes) < 60
  );
};

/** Refuses a day or a time that does not exist, which no line could say and Google would refuse. */
export const isReal = Schema.makeFilter((time: string) =>
  isRealTime(time) ? true : "there is no such day or time"
);

/** A moment with its offset, as RFC 3339 writes it: 2026-12-09T10:00:00+01:00 or …Z. */
export const Instant = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u
  ),
  isReal
).annotate({
  description:
    "A moment with its offset, as 2026-12-09T10:00:00+01:00 or 2026-12-09T09:00:00Z.",
});

/** A day, a local time of day, or a moment with its offset: when an event starts or ends. */
export const EventTime = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/u
  ),
  isReal
).annotate({
  description:
    "2026-12-09 for an all-day event; 2026-12-09T10:00 for a time in the calendar's time zone (or time_zone's); 2026-12-09T10:00:00+01:00 for a moment with its offset.",
});

/** An IANA time zone name, such as America/Chicago or UTC. */
export const TimeZone = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/u)
).annotate({ description: "An IANA time zone, such as America/Chicago." });

export const Email = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)
);

/** What an event's guest said: Google's four answers. */
export const Response = Schema.Literals([
  "needsAction",
  "accepted",
  "tentative",
  "declined",
]);

/** When an event is: a whole day or days, or a span of time. */
export const When = Schema.Union([
  Schema.Struct({
    all_day: Schema.Literal(true),
    end_date: Schema.String.annotate({
      description:
        "The day after the last day, as Google counts it: a one-day event on 2026-12-09 ends 2026-12-10.",
    }),
    start_date: Schema.String.annotate({ description: "The first day." }),
  }),
  Schema.Struct({
    all_day: Schema.Literal(false),
    end: Schema.String.annotate({
      description: "When it ends, with its offset.",
    }),
    start: Schema.String.annotate({
      description: "When it starts, with its offset.",
    }),
    time_zone: Schema.NullOr(Schema.String).annotate({
      description: "The time zone the event was written in, when it has one.",
    }),
  }),
]);
export type When = typeof When.Type;

export const Attendee = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  optional: Schema.Boolean,
  organizer: Schema.Boolean,
  response: Schema.NullOr(Response),
  self: Schema.Boolean.annotate({
    description:
      "This guest is the calendar the event was read from: the account itself in its own calendar, somebody else in theirs.",
  }),
});

/** One event, with the fields this worker stands behind. */
export const Event = Schema.Struct({
  attachments: Schema.Array(
    Schema.Struct({
      file_url: Schema.String,
      mime_type: Schema.NullOr(Schema.String),
      title: Schema.NullOr(Schema.String),
    })
  ).annotate({ description: "Google Drive files attached to it." }),
  attendees: Schema.Array(Attendee),
  attendees_omitted: Schema.Boolean.annotate({
    description: "Google left some guests out of attendees.",
  }),
  auto_decline: Schema.Literals(["none", "all", "new"]).annotate({
    description:
      "Which invitations at its time an out of office or focus time event declines; all also when Google does not say.",
  }),
  busy: Schema.Boolean.annotate({
    description:
      "The event blocks time; false for one marked free (Google's transparency).",
  }),
  calendar_id: Schema.String,
  color_id: Schema.NullOr(Schema.String).annotate({
    description:
      "Its own colour, an event colour id from google-calendar::colors::get; null for the calendar's.",
  }),
  description: Schema.NullOr(Schema.String),
  event_type: Schema.String.annotate({
    description:
      "default, outOfOffice, focusTime, workingLocation, birthday or fromGmail.",
  }),
  guests_can_invite_others: Schema.Boolean.annotate({
    description:
      "Guests may invite others, as it is set. Those who may change the event may do so whatever this says.",
  }),
  guests_can_modify: Schema.Boolean.annotate({
    description:
      "Guests may change the event, and so invite others and see each other too.",
  }),
  guests_can_see_other_guests: Schema.Boolean.annotate({
    description:
      "Guests see who else is on it, as it is set. Those who may change the event do whatever this says.",
  }),
  html_link: Schema.NullOr(Schema.String).annotate({
    description: "Where a person opens it in Google Calendar.",
  }),
  ical_uid: Schema.NullOr(Schema.String).annotate({
    description:
      "Its iCalendar UID, the same in every calendar the event is in; what google-calendar::events::import takes.",
  }),
  id: Schema.String,
  label_id: Schema.NullOr(Schema.String).annotate({
    description: "One of the calendar's event labels, when it has one.",
  }),
  location: Schema.NullOr(Schema.String),
  meet_link: Schema.NullOr(Schema.String).annotate({
    description:
      "The video call's address, such as a Google Meet link. Google makes a requested Meet link in the background: when a new event has none yet, read it again with google-calendar::events::get, which then gives another version too.",
  }),
  my_response: Schema.NullOr(Response).annotate({
    description:
      "What the calendar the event was read from answered the invitation: the account in its own calendar, somebody else in theirs. null when it is not a guest, such as its own event without guests.",
  }),
  organizer: Schema.NullOr(Schema.String).annotate({
    description:
      "The organizer's address: the calendar's own for an event made in it.",
  }),
  organizer_self: Schema.Boolean.annotate({
    description:
      "The calendar organizes the event; false for an invitation from someone else.",
  }),
  recurrence: Schema.Array(Schema.String).annotate({
    description:
      "How a repeating event repeats: its RRULE, EXRULE, RDATE and EXDATE lines as RFC 5545 writes them. [] for an event that does not repeat, and for a single occurrence (see recurring_event_id).",
  }),
  recurring_event_id: Schema.NullOr(Schema.String).annotate({
    description:
      "For one occurrence of a repeating event: the repeating event's id.",
  }),
  status: Schema.String.annotate({
    description: "confirmed, tentative or cancelled.",
  }),
  summary: Schema.NullOr(Schema.String).annotate({
    description: "The title; null when the calendar shows only busy times.",
  }),
  version: Schema.String.annotate({
    description:
      "Which version of the event this is, made by this worker from all that Google answers of it. No other version: guests' answers, their comments and how many they bring along, the account's own reminders, html_link, how far Google is with making a Meet link, and Google's counters. Give it with a change of the event, so that nothing is done once the event is another. A Meet link that appears after the event was read makes another version: read the event again before inviting guests to it.",
  }),
  visibility: Schema.String.annotate({
    description: "default, public, private or confidential.",
  }),
  when: Schema.NullOr(When).annotate({
    description:
      "null for an event the organizer deleted, of which Google keeps only the id and its status cancelled.",
  }),
});
export type Event = typeof Event.Type;

export const AgendaEvent = Schema.Struct({
  ...Event.fields,
  account: Schema.String.annotate({
    description: "The connected account the event was read from.",
  }),
});
export type AgendaEvent = typeof AgendaEvent.Type;

/** A calendar the agenda could not read, while the rest of its account answered. */
export const MissedCalendar = Schema.Struct({
  account: Schema.String,
  calendar_id: Schema.String,
  reason: Schema.String,
});

export const Interval = Schema.Struct({
  end: Schema.String,
  start: Schema.String,
});

/** One RFC 5545 line of a repeating event: RRULE, EXRULE, RDATE or EXDATE. */
export const RecurrenceLine = Schema.String.check(
  Schema.isPattern(/^(?:RRULE|EXRULE|RDATE|EXDATE)[:;]\S+$/u)
).annotate({
  description:
    "Such as RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10 or EXDATE;TZID=America/Chicago:20261221T100000.",
});

/** Google Calendar's kinds of event. */
export const EventType = Schema.Literals([
  "default",
  "outOfOffice",
  "focusTime",
  "workingLocation",
  "birthday",
  "fromGmail",
]);
