/* oxlint-disable no-redeclare, max-classes-per-file -- a schema and its type share a name; three failures of the worker's own, a few lines each. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used, and
// the functions that read across accounts ask every connected one.
import { Schema } from "effect";
import { Missed, reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { service } from "./service.ts";
import {
  AgendaEvent,
  Calendar,
  CalendarId,
  Email,
  Event,
  EventTime,
  Instant,
  Interval,
  MissedCalendar,
  TimeZone,
} from "./shapes.ts";

// What callers read in the answers, from one import.
export {
  AgendaEvent,
  Attendee,
  Calendar,
  CalendarId,
  Event,
  Response,
  When,
} from "./shapes.ts";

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

/** The event was cancelled: there is nothing left to answer. */
export class EventCancelled extends Schema.TaggedError<EventCancelled>()(
  "EventCancelled",
  { event_id: Schema.String }
) {
  override get message() {
    return `Event ${this.event_id} was cancelled by its organizer, so there is no invitation to answer.`;
  }
}

/** What any Calendar function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

const calendarId = Schema.optionalKey(
  CalendarId.annotate({
    description:
      "Which calendar, from google-calendar::calendars::list; primary, the account's own, unless given.",
  })
);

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

export const agenda = defineFunction({
  ...reads,
  description:
    "Lists events between two times (now to the agendaDays setting unless given) from every calendar shown in Google Calendar, of every connected Google account or the one named, sorted by when they start. Repeating events come as their single occurrences.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::agenda",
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
        "By when they start, whatever the time zones of their calendars; an all-day event starts at midnight in its calendar's time zone (or time_zone's), before timed events starting then. Every event carries its account and calendar.",
    }),
    missed: Schema.Array(Missed).annotate({
      description: "Accounts that could not be asked, and why.",
    }),
    missed_calendars: Schema.Array(MissedCalendar),
    truncated: Schema.Boolean.annotate({
      description:
        "A calendar had more events than the mostEvents setting allows (Google offered another page); narrow the range.",
    }),
  }),
});

export const listCalendars = defineFunction({
  ...reads,
  description:
    "Lists the calendars in Google Calendar of every connected Google account, or the one named, with their ids, time zones, what the account may do with each and whether it is shown.",
  error: Failure,
  id: "google-calendar::calendars::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    calendars: Schema.Array(Calendar),
    missed: Schema.Array(Missed),
  }),
});

export const freeBusy = defineFunction({
  ...reads,
  description:
    "When a person is busy between two times (now to the agendaDays setting unless given), across every connected Google account or the one named: the busy intervals of all of them merged, and each account's own. Event titles are not read.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::free-busy",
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
        "Every busy interval of every calendar Google could read, overlapping ones merged, in UTC, by start. A calendar with errors is left out: check complete before reading a gap as free.",
    }),
    complete: Schema.Boolean.annotate({
      description:
        "Every calendar asked was read. When false, a calendar in accounts has errors and its busy times are not in busy.",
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
  id: "google-calendar::events::get",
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
  id: "google-calendar::events::create",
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
    "Answers an invitation in a Google Calendar as the guest whose calendar it is (the account's own unless calendar_id names another): accepted, declined or tentative, with an optional note to the organizer. The other guests and their answers stay as they are. An occurrence's id answers that occurrence; its recurring_event_id answers the whole series.",
  error: Schema.Union([Failure, NotInvited, EventCancelled]),
  id: "google-calendar::events::respond",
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
