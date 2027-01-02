// Events made, changed and imported without asking, because they have no guests. What
// reaches others is in event-asks-contracts.ts, reading in event-read-contracts.ts.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { HANDS_BACK, RunFailure } from "./asks.ts";
import { Reminder } from "./calendar-shapes.ts";
import {
  account,
  AlreadyThere,
  BadTimes,
  calendarId,
  CannotTellUid,
  NotThatEvent,
  SomebodyElsesPrimary,
  version,
} from "./common.ts";
import { extras, guestsElsewhere, notInvited } from "./event-extras.ts";
import { Event, EventTime, RecurrenceLine, TimeZone } from "./shapes.ts";

const eventId = Id.annotate({ description: "The event's id." });

const recurrence = Schema.optionalKey(
  Schema.Array(RecurrenceLine).check(Schema.isMaxLength(50)).annotate({
    description:
      'Make it repeat: RRULE, EXRULE, RDATE and EXDATE lines as RFC 5545 writes them, such as ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270331T000000Z", "EXDATE;TZID=America/Chicago:20261223T100000"]. start and end are the first occurrence.',
  })
);

const Reminders = Schema.Array(Reminder).check(Schema.isMaxLength(5));

const REMINDERS =
  "The account's own reminders before the start, in place of the calendar's; [] for none.";

const timeZone = Schema.optionalKey(
  TimeZone.annotate({
    description:
      "The time zone local times are in, and the event's; the calendar's own unless given. A repeating event always has one.",
  })
);

/** What an event is made of beside its guests, wherever one is made. */
export const newEvent = {
  ...extras,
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
  reminders: Schema.optionalKey(
    Reminders.annotate({
      description: `${REMINDERS} The calendar's unless given.`,
    })
  ),
  start: EventTime,
  summary: Schema.String.annotate({ description: "The title." }),
  time_zone: timeZone,
};

export const createEvent = defineFunction({
  title: "Create an event",
  ...writes,
  description:
    "Creates an event without guests in a Google Calendar. start and end are days (all-day; end is the day after the last day), local times in the calendar's time zone, or moments with their offset. It can repeat (recurrence rules), carry a Google Meet link and set reminders. Guests, visibility public, somebody else's primary calendar and one everyone on the internet can see fail with AsksFirst, making nothing: google-calendar::events::create-any does those, once the person approved it.",
  error: Schema.Union([RunFailure, BadTimes]),
  id: "google-calendar::events::create",
  input: Schema.Struct({
    account,
    ...newEvent,
    ...notInvited("google-calendar::events::create-any"),
    calendar_id: calendarId,
  }),
  onBehalf: "nobody_else",
  output: Event,
});

/** What a change of an event may replace. */
export const changeable = {
  ...extras,
  busy: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "false to show the time as free." })
  ),
  description: Schema.optionalKey(Schema.String),
  end: Schema.optionalKey(EventTime),
  location: Schema.optionalKey(Schema.String),
  recurrence,
  reminders: Schema.optionalKey(
    Schema.NullOr(Reminders).annotate({
      description: `${REMINDERS} null for the calendar's again.`,
    })
  ),
  end_time_zone: Schema.optionalKey(
    Schema.NullOr(TimeZone).annotate({
      description:
        "The end's own time zone, where it is not time_zone; null for none.",
    })
  ),
  start: Schema.optionalKey(EventTime),
  summary: Schema.optionalKey(Schema.String),
  time_zone: Schema.optionalKey(
    Schema.NullOr(TimeZone).annotate({
      description:
        "The time zone local times are in, and the event's from then on, both ends unless end_time_zone is given; with only one of start and end given, that one's, and with end and end_time_zone the start's; null takes it away, for times with their offset.",
    })
  ),
};

/** The same as Google has it: a value a change would not take still comes back. */
const Before = Schema.Struct({
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        file_url: Schema.String,
        title: Schema.optionalKey(Schema.String),
      })
    )
  ),
  busy: Schema.optionalKey(Schema.Boolean),
  color_id: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  end: Schema.optionalKey(Schema.String),
  end_time_zone: Schema.optionalKey(Schema.NullOr(Schema.String)),
  guests_can_invite_others: Schema.optionalKey(Schema.Boolean),
  guests_can_modify: Schema.optionalKey(Schema.Boolean),
  guests_can_see_other_guests: Schema.optionalKey(Schema.Boolean),
  label_id: Schema.optionalKey(Schema.String),
  location: Schema.optionalKey(Schema.String),
  recurrence: Schema.optionalKey(Schema.Array(Schema.String)),
  reminders: Schema.optionalKey(Schema.NullOr(Schema.Array(Reminder))),
  start: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  time_zone: Schema.optionalKey(Schema.NullOr(Schema.String)),
  visibility: Schema.optionalKey(
    Schema.Literals(["default", "public", "private"])
  ),
});

export const MEET =
  "true adds a Google Meet link to an event without one; one that has a link keeps it. before does not name it, and nothing here takes it off again: the person removes it in Google Calendar.";

const addMeet = Schema.optionalKey(
  Schema.Boolean.annotate({ description: MEET })
);

export const updateEvent = defineFunction({
  title: "Change an event",
  ...writes,
  description: `Changes an event without guests in a Google Calendar that is not somebody else's primary one: only the fields given change; recurrence and attachments replace the whole list. On a repeating event it changes every occurrence; on an occurrence's id, that occurrence only. ${HANDS_BACK} Colour and label alone change on an event with guests too, since they do not see them, and reminders alone on any event, since Google keeps them for each account by itself. AsksFirst says what it leaves to google-calendar::events::update-any, changing nothing: guests, an event with guests or one another calendar organizes, somebody else's primary calendar, details shown to more people, or to fewer where somebody else has access, a calendar everyone on the internet can see, new times for a repeating event with dates changed one by one or for one that declines invitations, and anything but its reminders, colour and label of out of office or a working location.`,
  error: Schema.Union([RunFailure, BadTimes, NotThatEvent]),
  id: "google-calendar::events::update",
  input: Schema.Struct({
    account,
    ...changeable,
    ...guestsElsewhere("google-calendar::events::update-any"),
    calendar_id: calendarId,
    id: eventId,
    meet: addMeet,
    version,
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Event.fields,
    before: Schema.optionalKey(
      Before.annotate({
        description:
          "What this call replaced, as it was just before; time_zone or end_time_zone is null where there was none, and this call may have added one. Give it back to google-calendar::events::update to undo it. Showing its details to more people again asks the person.",
      })
    ),
  }),
});

export const importEvent = defineFunction({
  title: "Copy in an event from elsewhere",
  ...writes,
  description:
    "Puts a copy of an event from elsewhere into a Google Calendar by its iCalendar UID, without guests, as Google Calendar's own import does: for an event that exists in another calendar or app. It never changes one: a UID the calendar or its bin has already fails with AlreadyThere. When Google does not say whether the UID is there, it fails with CannotTellUid. Guests and a calendar everyone on the internet can see fail with AsksFirst, somebody else's primary calendar with SomebodyElsesPrimary, making nothing: no function imports there.",
  error: Schema.Union([
    RunFailure,
    AlreadyThere,
    BadTimes,
    CannotTellUid,
    SomebodyElsesPrimary,
  ]),
  id: "google-calendar::events::import",
  input: Schema.Struct({
    account,
    ...notInvited("google-calendar::events::create-any"),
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
  onBehalf: "nobody_else",
  output: Event,
});
