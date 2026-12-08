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

/** A moment with its offset, as RFC 3339 writes it: 2026-12-09T10:00:00+01:00 or …Z. */
export const Instant = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/u
  )
).annotate({
  description:
    "A moment with its offset, as 2026-12-09T10:00:00+01:00 or 2026-12-09T09:00:00Z.",
});

/** A day, a local time of day, or a moment with its offset: when an event starts or ends. */
export const EventTime = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/u
  )
).annotate({
  description:
    "2026-12-09 for an all-day event; 2026-12-09T10:00 for a time in the calendar's time zone (or time_zone's); 2026-12-09T10:00:00+01:00 for a moment with its offset.",
});

/** An IANA time zone name, such as Europe/Zurich or UTC. */
export const TimeZone = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/u)
).annotate({ description: "An IANA time zone, such as Europe/Zurich." });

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
    description: "This guest is the account itself.",
  }),
});

/** One event, with the fields this worker stands behind. */
export const Event = Schema.Struct({
  attendees: Schema.Array(Attendee),
  busy: Schema.Boolean.annotate({
    description:
      "The event blocks time; false for one marked free (Google's transparency).",
  }),
  calendar_id: Schema.String,
  description: Schema.NullOr(Schema.String),
  html_link: Schema.NullOr(Schema.String).annotate({
    description: "Where a person opens it in Google Calendar.",
  }),
  ical_uid: Schema.NullOr(Schema.String).annotate({
    description:
      "Its iCalendar UID, the same in every calendar the event is in; what google-calendar::events::import takes.",
  }),
  id: Schema.String,
  location: Schema.NullOr(Schema.String),
  meet_link: Schema.NullOr(Schema.String).annotate({
    description:
      "The video call's address, such as a Google Meet link. Google makes a requested Meet link in the background: when a new event has none yet, read it again with google-calendar::events::get.",
  }),
  my_response: Schema.NullOr(Response).annotate({
    description:
      "What the account answered the invitation; null when it is not a guest, such as its own event without guests.",
  }),
  organizer_self: Schema.Boolean.annotate({
    description: "The account organizes the event.",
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

/** A calendar as it is in an account's list: how this account sees and shows it. */
export const ListEntry = Schema.Struct({
  access_role: Schema.String.annotate({
    description:
      "owner, writer, reader or freeBusyReader: what the account may do with it.",
  }),
  color: Schema.NullOr(Schema.String).annotate({
    description: "Its colour in Google Calendar, as #rrggbb.",
  }),
  hidden: Schema.Boolean.annotate({
    description: "Hidden from the list in Google Calendar.",
  }),
  id: Schema.String,
  primary: Schema.Boolean.annotate({
    description: "The account's own calendar.",
  }),
  selected: Schema.Boolean.annotate({
    description: "Its events are shown in Google Calendar.",
  }),
  summary: Schema.String.annotate({
    description:
      "Its name, as the person renamed it for themselves if they did.",
  }),
  time_zone: Schema.NullOr(Schema.String),
});
export type ListEntry = typeof ListEntry.Type;

/** A calendar in the list of one of several accounts. */
export const Calendar = Schema.Struct({
  ...ListEntry.fields,
  account: Schema.String,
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
    "Such as RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10 or EXDATE;TZID=Europe/Zurich:20261221T100000.",
});

/** A calendar itself, the same for everyone who has it: its name, place and time zone. */
export const CalendarInfo = Schema.Struct({
  data_owner: Schema.NullOr(Schema.String).annotate({
    description:
      "Who owns a secondary calendar's data; null for a primary one.",
  }),
  description: Schema.NullOr(Schema.String),
  id: Schema.String,
  location: Schema.NullOr(Schema.String),
  summary: Schema.String,
  time_zone: Schema.NullOr(Schema.String),
});
export type CalendarInfo = typeof CalendarInfo.Type;

/** Who may do what with a calendar. */
export const Role = Schema.Literals([
  "none",
  "freeBusyReader",
  "reader",
  "writerWithoutPrivateAccess",
  "writer",
  "owner",
]);

/** One sharing rule of a calendar. */
export const AclRule = Schema.Struct({
  id: Schema.String.annotate({
    description: "The rule's id, such as user:ada@example.com.",
  }),
  role: Schema.String.annotate({
    description:
      "none, freeBusyReader, reader, writerWithoutPrivateAccess, writer or owner.",
  }),
  scope_type: Schema.String.annotate({
    description: "default (anyone, public), user, group or domain.",
  }),
  scope_value: Schema.NullOr(Schema.String).annotate({
    description: "The address or domain; null for default.",
  }),
});
export type AclRule = typeof AclRule.Type;

/**
 * A sharing rule's id: the scope and its address or domain, such as user:ada@example.com, or
 * default. No slash, so it stays one part of the address.
 */
export const RuleId = Schema.String.check(
  Schema.isPattern(/^(?=.*[A-Za-z0-9])[A-Za-z0-9._@:+-]+$/u)
).annotate({ description: "A rule's id from google-calendar::acl::list." });

export const Color = Schema.Struct({
  background: Schema.String,
  foreground: Schema.String,
  id: Schema.String,
});

export const Setting = Schema.Struct({
  id: Schema.String.annotate({
    description: "Such as timezone, locale, weekStart or format24HourTime.",
  }),
  value: Schema.String,
});
