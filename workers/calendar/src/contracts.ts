/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; two failures of the worker's own. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used, and
// the functions that read across accounts ask every connected one.
import { Schema } from "effect";
import { Missed, reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** Times that cannot make an event or a range: an end before the start, a date with a time. */
export class BadTimes extends Schema.TaggedError<BadTimes>()("BadTimes", {
  reason: Schema.String,
}) {
  override get message() {
    return `The times do not fit together: ${this.reason}`;
  }
}

/** The account is not on the event's guest list, so it has no invitation to answer. */
export class NotInvited extends Schema.TaggedError<NotInvited>()("NotInvited", {
  event_id: Schema.String,
}) {
  override get message() {
    return `The account is not a guest of event ${this.event_id}, so there is no invitation to answer.`;
  }
}

/** What any Calendar function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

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
    "A calendar's id from calendar::calendars::list, or primary for the account's own calendar.",
});

const calendarId = Schema.optionalKey(
  CalendarId.annotate({
    description:
      "Which calendar, from calendar::calendars::list; primary, the account's own, unless given.",
  })
);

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

const Email = Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u));

const range = {
  days: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 366, minimum: 1 })).annotate({
      description:
        "How many days from `from` to look at when `to` is not given; the agendaDays setting unless given.",
    })
  ),
  from: Schema.optionalKey(
    Instant.annotate({ description: "Where to start; now unless given." })
  ),
  to: Schema.optionalKey(
    Instant.annotate({
      description: "Where to end; `from` plus `days` unless given.",
    })
  ),
};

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
  id: Schema.String,
  location: Schema.NullOr(Schema.String),
  meet_link: Schema.NullOr(Schema.String).annotate({
    description: "The video call's address, such as a Google Meet link.",
  }),
  my_response: Schema.NullOr(Response).annotate({
    description:
      "What the account answered the invitation; null when it is not a guest, such as its own event without guests.",
  }),
  organizer_self: Schema.Boolean.annotate({
    description: "The account organizes the event.",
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
  when: When,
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

export const agenda = defineFunction({
  ...reads,
  description:
    "Lists events between two times (now to the agendaDays setting unless given) from every calendar shown in Google Calendar, of every connected Google account or the one named, sorted by when they start. Repeating events come as their single occurrences.",
  error: Schema.Union([Failure, BadTimes]),
  id: "calendar::agenda",
  input: Schema.Struct({
    account,
    calendar_ids: Schema.optionalKey(
      Schema.Array(CalendarId)
        .check(Schema.isMinLength(1), Schema.isMaxLength(50))
        .annotate({
          description:
            "Read only these calendars, in each account asked, in place of the ones shown.",
        })
    ),
    ...range,
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only events with these words in their title, description, location or guests.",
      })
    ),
    time_zone: Schema.optionalKey(
      TimeZone.annotate({
        description:
          "Write times in this time zone; each calendar's own unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    events: Schema.Array(AgendaEvent).annotate({
      description:
        "By day, all-day events first, then by start time; every event carries its account and calendar.",
    }),
    missed: Schema.Array(Missed).annotate({
      description: "Accounts that could not be asked, and why.",
    }),
    missed_calendars: Schema.Array(MissedCalendar),
    truncated: Schema.Boolean.annotate({
      description:
        "A calendar had more events than the mostEvents setting allows; narrow the range.",
    }),
  }),
});

export const Calendar = Schema.Struct({
  access_role: Schema.String.annotate({
    description:
      "owner, writer, reader or freeBusyReader: what the account may do with it.",
  }),
  account: Schema.String,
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

export const listCalendars = defineFunction({
  ...reads,
  description:
    "Lists the calendars in Google Calendar of every connected Google account, or the one named, with their ids, time zones, what the account may do with each and whether it is shown.",
  error: Failure,
  id: "calendar::calendars::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    calendars: Schema.Array(Calendar),
    missed: Schema.Array(Missed),
  }),
});

const Interval = Schema.Struct({ end: Schema.String, start: Schema.String });

export const freeBusy = defineFunction({
  ...reads,
  description:
    "When a person is busy between two times (now to the agendaDays setting unless given), across every connected Google account or the one named: the busy intervals of all of them merged, and each account's own. Event titles are not read.",
  error: Schema.Union([Failure, BadTimes]),
  id: "calendar::free-busy",
  input: Schema.Struct({
    account,
    calendar_ids: Schema.optionalKey(
      Schema.Array(CalendarId)
        .check(Schema.isMinLength(1), Schema.isMaxLength(50))
        .annotate({
          description:
            "Calendars to ask, in each account asked, such as a colleague's address; each account's primary unless given.",
        })
    ),
    ...range,
  }),
  output: Schema.Struct({
    accounts: Schema.Array(
      Schema.Struct({
        account: Schema.String,
        calendars: Schema.Array(
          Schema.Struct({
            busy: Schema.Array(Interval),
            calendar_id: Schema.String,
            errors: Schema.Array(Schema.String).annotate({
              description:
                "Why Google could not say, such as notFound; when not empty the calendar's busy list is not to be trusted.",
            }),
          })
        ),
      })
    ),
    busy: Schema.Array(Interval).annotate({
      description:
        "Every busy interval of every calendar asked, overlapping ones merged, in UTC, by start.",
    }),
    from: Schema.String,
    missed: Schema.Array(Missed),
    to: Schema.String,
  }),
});

export const getEvent = defineFunction({
  ...reads,
  description:
    "Reads one event of a Google Calendar: when, title, place, description, guests and what each answered, the video link.",
  error: Failure,
  id: "calendar::events::get",
  input: Schema.Struct({ account, calendar_id: calendarId, id: Id }),
  output: Event,
});

const SendUpdates = Schema.optionalKey(
  Schema.Literals(["all", "externalOnly", "none"]).annotate({
    description:
      "Who Google emails about it: all guests, only those outside Google Calendar, or none. Google's default, none, unless given.",
  })
);

export const createEvent = defineFunction({
  ...writes,
  description:
    "Creates an event in a Google Calendar. start and end are days (all-day; end is the day after the last day), local times in the calendar's time zone, or moments with their offset. It can invite guests, add a Google Meet link and set reminders.",
  error: Schema.Union([Failure, BadTimes]),
  id: "calendar::events::create",
  input: Schema.Struct({
    account,
    attendees: Schema.optionalKey(
      Schema.Array(Email).annotate({
        description: "Addresses of the guests to invite.",
      })
    ),
    calendar_id: calendarId,
    description: Schema.optionalKey(Schema.String),
    end: EventTime,
    location: Schema.optionalKey(Schema.String),
    meet: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Add a Google Meet link." })
    ),
    reminders: Schema.optionalKey(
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
    ),
    send_updates: SendUpdates,
    start: EventTime,
    summary: Schema.String.annotate({ description: "The title." }),
    time_zone: Schema.optionalKey(
      TimeZone.annotate({
        description:
          "The time zone local times are in, and the event's; the calendar's own unless given.",
      })
    ),
  }),
  output: Event,
});

export const respond = defineFunction({
  ...writes,
  description:
    "Answers an invitation in a Google Calendar as the account: accepted, declined or tentative, with an optional note to the organizer. The other guests and their answers stay as they are.",
  error: Schema.Union([Failure, NotInvited]),
  id: "calendar::events::respond",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    comment: Schema.optionalKey(
      Schema.String.annotate({ description: "A note to the organizer." })
    ),
    id: Id.annotate({ description: "The event's id." }),
    response: Schema.Literals(["accepted", "declined", "tentative"]),
    send_updates: SendUpdates,
  }),
  output: Event,
});
