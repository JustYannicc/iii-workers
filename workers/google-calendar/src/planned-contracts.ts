// What a person can do in Google Calendar that Google's API does not offer. Each has its function
// already, under the name and with the input and output it will keep, so a caller's code does not
// change the day its route is built: today it fails with NeedsAnotherRoute, naming that route.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";
import { Id } from "signalbox-connect/service";

import { ListEntry, Setting, WorkingHours } from "./calendar-shapes.ts";
import {
  account,
  BadTimes,
  calendarId,
  EventCancelled,
  Failure,
  NeedsAnotherRoute,
  NotInvited,
} from "./common.ts";
import {
  CalendarId,
  Email,
  Event,
  EventTime,
  Instant,
  TimeZone,
} from "./shapes.ts";

/**
 * What every refusing function shares: its failures, and a description that says it refuses. A
 * function whose route will check times or invitations declares those failures now, so its
 * contract does not change when the route is built.
 */
const refusing = (description: string) => ({
  description: `${description} Not offered yet: fails with NeedsAnotherRoute, which names the planned route.`,
  error: Schema.Union([Failure, NeedsAnotherRoute]),
});
const refusingTimes = (description: string) => ({
  ...refusing(description),
  error: Schema.Union([Failure, NeedsAnotherRoute, BadTimes]),
});

const eventId = Id.annotate({ description: "The event's id." });
const Minutes = Schema.Int.check(
  Schema.isBetween({ maximum: 1440, minimum: 1 })
);
const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));

export const restoreEvent = defineFunction({
  ...writes,
  ...refusing("Takes a deleted event back out of Google Calendar's bin."),
  id: "google-calendar::events::restore",
  input: Schema.Struct({ account, calendar_id: calendarId, id: eventId }),
  output: Event,
});

export const proposeTime = defineFunction({
  ...writes,
  ...refusing(
    "Proposes another time for an event to its organizer, as a guest, with an optional note."
  ),
  error: Schema.Union([
    Failure,
    NeedsAnotherRoute,
    BadTimes,
    NotInvited,
    EventCancelled,
  ]),
  id: "google-calendar::events::propose-time",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    comment: Schema.optionalKey(Schema.String),
    end: EventTime,
    id: eventId,
    start: EventTime,
    time_zone: Schema.optionalKey(TimeZone),
  }),
  output: Event,
});

export const changeOwner = defineFunction({
  ...writes,
  ...refusing(
    "Asks another person to take over an event as its organizer (Change owner)."
  ),
  id: "google-calendar::events::change-owner",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    id: eventId,
    new_owner: Email.annotate({ description: "The new organizer's address." }),
  }),
  output: Event,
});

export const emailGuests = defineFunction({
  ...writes,
  ...refusing(
    "Emails an event's guests, as Google Calendar's Email guests does."
  ),
  id: "google-calendar::events::email-guests",
  input: Schema.Struct({
    account,
    body: Schema.String.check(Schema.isMinLength(1)),
    calendar_id: calendarId,
    id: eventId,
    include_declined: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Email guests who declined too; false unless given.",
      })
    ),
    subject: Schema.optionalKey(
      Schema.String.annotate({ description: "The event's title unless given." })
    ),
  }),
  output: Schema.Struct({ sent_to: Schema.Array(Email) }),
});

export const createAppointmentSchedule = defineFunction({
  ...writes,
  ...refusingTimes(
    "Makes a booking page (appointment schedule): people pick a free slot of the given length in the hours given, and their booking lands as an event."
  ),
  id: "google-calendar::appointment-schedules::create",
  input: Schema.Struct({
    account,
    availability: WorkingHours.fields.times
      .check(Schema.isMinLength(1))
      .annotate({
        description: "The hours bookings may fall in, per weekday.",
      }),
    buffer_minutes: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 240, minimum: 0 }))
    ),
    description: Schema.optionalKey(Schema.String),
    duration_minutes: Minutes,
    from: Schema.optionalKey(
      Day.annotate({ description: "First bookable day; today unless given." })
    ),
    location: Schema.optionalKey(Schema.String),
    max_per_day: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    meet: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Add a Meet link to each booking.",
      })
    ),
    summary: Schema.String.check(Schema.isMinLength(1)),
    time_zone: Schema.optionalKey(TimeZone),
    to: Schema.optionalKey(
      Day.annotate({
        description: "Last bookable day; open-ended unless given.",
      })
    ),
  }),
  output: Schema.Struct({
    booking_url: Schema.String,
    id: Schema.String,
  }),
});

export const updateSetting = defineFunction({
  ...writes,
  ...refusing(
    "Changes one of the account's Google Calendar settings, such as weekStart or format24HourTime. Working hours, a calendar's notifications and its default reminders change now: google-calendar::calendars::update and google-calendar::calendar-list::update."
  ),
  id: "google-calendar::settings::update",
  input: Schema.Struct({
    account,
    id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)).annotate({
      description: "A setting's id from google-calendar::settings::list.",
    }),
    value: Schema.String,
  }),
  output: Setting,
});

export const subscribeUrl = defineFunction({
  ...writes,
  ...refusing(
    "Subscribes the account to a calendar by its iCal address, which Google then keeps up to date (Other calendars, From URL). A copy at one moment works now: google-calendar::events::import-ics."
  ),
  id: "google-calendar::calendar-list::subscribe-url",
  input: Schema.Struct({
    account,
    color: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/u))
    ),
    summary_override: Schema.optionalKey(Schema.String),
    url: Schema.String.check(
      Schema.isPattern(/^(?:https?|webcal):\/\/\S+$/u)
    ).annotate({
      description: "The calendar's iCal address, https:// or webcal://.",
    }),
  }),
  output: ListEntry,
});

export const secretAddress = defineFunction({
  ...reads,
  ...refusing("Reads a calendar's secret iCal address (Integrate calendar)."),
  id: "google-calendar::calendars::secret-address",
  input: Schema.Struct({ account, calendar_id: calendarId }),
  output: Schema.Struct({ secret_ical_url: Schema.String }),
});

export const printCalendar = defineFunction({
  ...reads,
  ...refusingTimes(
    "Prints calendars for a span of time as a PDF, as Google Calendar's Print does. The same events as data come now from google-calendar::agenda."
  ),
  id: "google-calendar::calendars::print",
  input: Schema.Struct({
    account,
    calendar_ids: Schema.optionalKey(
      Schema.Array(CalendarId).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(50)
      )
    ),
    from: Instant,
    to: Instant,
    view: Schema.Literals(["day", "week", "month", "schedule"]),
  }),
  output: Schema.Struct({
    content_type: Schema.Literal("application/pdf"),
    pdf_base64: Schema.String,
  }),
});

const Room = Schema.Struct({
  building_id: Schema.NullOr(Schema.String),
  capacity: Schema.NullOr(Schema.Int),
  email: Schema.String.annotate({
    description: "Add it as a guest of an event to book the room.",
  }),
  floor: Schema.NullOr(Schema.String),
  free: Schema.NullOr(Schema.Boolean).annotate({
    description: "Free throughout free_between; null when it was not given.",
  }),
  name: Schema.String,
});

export const listRooms = defineFunction({
  ...reads,
  ...refusingTimes(
    "Finds the organization's meeting rooms, optionally only those free between two moments and big enough."
  ),
  id: "google-calendar::rooms::list",
  input: Schema.Struct({
    account,
    building_id: Schema.optionalKey(Schema.String),
    floor: Schema.optionalKey(Schema.String),
    free_between: Schema.optionalKey(
      Schema.Struct({ from: Instant, to: Instant }).annotate({
        description: "Say which rooms are free throughout this span.",
      })
    ),
    min_capacity: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
  output: Schema.Struct({ rooms: Schema.Array(Room) }),
});

const Task = Schema.Struct({
  completed: Schema.Boolean,
  due: Schema.NullOr(Day),
  id: Schema.String,
  list_id: Schema.String,
  notes: Schema.NullOr(Schema.String),
  title: Schema.String,
});

export const listTasks = defineFunction({
  ...reads,
  ...refusing("Lists the tasks Google Calendar shows, from Google Tasks."),
  id: "google-calendar::tasks::list",
  input: Schema.Struct({
    account,
    due_from: Schema.optionalKey(Day),
    due_to: Schema.optionalKey(Day),
    list_id: Schema.optionalKey(Schema.String),
    show_completed: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({ tasks: Schema.Array(Task) }),
});

export const createTask = defineFunction({
  ...writes,
  ...refusing("Adds a task, as Google Calendar's Create, Task does."),
  id: "google-calendar::tasks::create",
  input: Schema.Struct({
    account,
    due: Schema.optionalKey(Day),
    list_id: Schema.optionalKey(Schema.String),
    notes: Schema.optionalKey(Schema.String),
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  output: Task,
});
