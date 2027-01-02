// What a person can do in Google Calendar that Google's API does not offer. Each has its function
// already, under the name and with the output it will keep: today it fails with NeedsAnotherRoute,
// naming its planned route. One that reaches others will ask the person first, and will then also
// take what the person knows the thing by, as the functions that ask today do.
import { Id } from "connect/service";
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeId, NeedsPersonApproval } from "person-approval/contract";
import { asked } from "person-approval/line";

import { describedBy } from "./asks.ts";
import { ApiListEntry, Setting, WorkingHours } from "./calendar-shapes.ts";
import {
  account,
  BadTimes,
  calendarId,
  EventCancelled,
  Failure,
  NeedsAnotherRoute,
  NotInvited,
  notOffered,
  notOfferedSend,
} from "./common.ts";
import {
  bookingLine,
  changeOwnerLine,
  emailGuestsLine,
  proposeLine,
  restoreLine,
  subscribeLine,
} from "./planned-lines.ts";
import { Email, Event, EventTime, isReal, TimeZone } from "./shapes.ts";

const eventId = Id.annotate({ description: "The event's id." });
const Minutes = Schema.Int.check(
  Schema.isBetween({ maximum: 1440, minimum: 1 })
);
export const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  isReal
);

const restore = asked(
  Schema.Struct({ account, calendar_id: calendarId, id: eventId }),
  restoreLine
);
export const restoreEvent = defineFunction({
  title: "Restore a deleted event (not offered)",
  ...writes,
  ...notOfferedSend("Takes a deleted event back out of Google Calendar's bin."),
  approvalDescribe: describeId({ id: "google-calendar::events::restore" }),
  id: "google-calendar::events::restore",
  input: restore.input,
  onBehalf: "sends",
  output: Event,
  refuses:
    "Google's API documents no way to take an event out of the bin that is proven here.",
});

const propose = asked(
  Schema.Struct({
    account,
    calendar_id: calendarId,
    comment: Schema.optionalKey(Schema.String),
    end: EventTime,
    id: eventId,
    start: EventTime,
    time_zone: Schema.optionalKey(TimeZone),
  }),
  proposeLine
);
export const proposeTime = defineFunction({
  title: "Propose another time (not offered)",
  ...writes,
  ...notOffered(
    "Proposes another time for an event to its organizer, as a guest, with an optional note. Google Calendar offers that for no all-day event and none with more than 200 guests."
  ),
  error: Schema.Union([
    Failure,
    NeedsAnotherRoute,
    NeedsPersonApproval,
    BadTimes,
    NotInvited,
    EventCancelled,
  ]),
  approvalDescribe: describeId({ id: "google-calendar::events::propose-time" }),
  id: "google-calendar::events::propose-time",
  input: propose.input,
  onBehalf: "sends",
  output: Event,
  refuses:
    "Google's API lets a guest answer an invitation but not propose another time.",
});

const giveOver = asked(
  Schema.Struct({
    account,
    calendar_id: calendarId,
    id: eventId,
    new_owner: Email.annotate({ description: "The new organizer's address." }),
  }),
  changeOwnerLine
);
export const changeOwner = defineFunction({
  title: "Change an event's owner (not offered)",
  ...writes,
  ...notOfferedSend(
    "Asks another person to take over an event as its organizer (Change owner). It is theirs once they accept, within 60 days."
  ),
  approvalDescribe: describeId({ id: "google-calendar::events::change-owner" }),
  id: "google-calendar::events::change-owner",
  input: giveOver.input,
  onBehalf: "sends",
  output: Event,
  refuses: "Google's API sends nobody the offer to take over an event.",
});

const email = asked(
  Schema.Struct({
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
  emailGuestsLine
);
export const emailGuests = defineFunction({
  title: "Email the guests (not offered)",
  ...writes,
  ...notOfferedSend(
    "Emails an event's guests, as Google Calendar's Email guests does."
  ),
  approvalDescribe: describeId({ id: "google-calendar::events::email-guests" }),
  id: "google-calendar::events::email-guests",
  input: email.input,
  onBehalf: "sends",
  output: Schema.Struct({ sent_to: Schema.Array(Email) }),
  refuses: "Google's Calendar API sends guests no message of the caller's own.",
});

const booking = asked(
  Schema.Struct({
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
  bookingLine
);
export const createAppointmentSchedule = defineFunction({
  title: "Offer bookable times (not offered)",
  ...writes,
  ...notOfferedSend(
    "Makes a booking page (appointment schedule): people pick a free slot of the given length in the hours given, and their booking lands as an event."
  ),
  approvalDescribe: describeId({
    id: "google-calendar::appointment-schedules::create",
  }),
  id: "google-calendar::appointment-schedules::create",
  input: booking.input,
  onBehalf: "sends",
  output: Schema.Struct({
    booking_url: Schema.String,
    id: Schema.String,
  }),
  refuses: "Google's API has no appointment schedules.",
});

export const updateSetting = defineFunction({
  title: "Change settings (not offered)",
  ...writes,
  ...notOffered(
    "Changes one of the account's Google Calendar settings, such as weekStart or format24HourTime. Working hours, a calendar's notifications and its default reminders change now: google-calendar::calendars::update-any for the working hours, which asks the person, and google-calendar::calendar-list::update for the others."
  ),
  id: "google-calendar::settings::update",
  input: Schema.Struct({
    account,
    id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)).annotate({
      description: "A setting's id from google-calendar::settings::list.",
    }),
    value: Schema.String,
  }),
  onBehalf: "nobody_else",
  output: Setting,
  refuses: "Google's API reads the account's settings but cannot change them.",
});

const subscribe = asked(
  Schema.Struct({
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
  subscribeLine
);
export const subscribeUrl = defineFunction({
  title: "Subscribe by address (not offered)",
  ...writes,
  ...notOfferedSend(
    "Subscribes the account to a calendar by its iCal address, which Google then keeps up to date (Other calendars, From URL). A copy at one moment works now: google-calendar::events::import-ics."
  ),
  approvalDescribe: describeId({
    id: "google-calendar::calendar-list::subscribe-url",
  }),
  id: "google-calendar::calendar-list::subscribe-url",
  input: subscribe.input,
  onBehalf: "sends",
  output: ApiListEntry,
  refuses: "Google's API adds no calendar by its iCal address.",
});

export const Task = Schema.Struct({
  completed: Schema.Boolean,
  due: Schema.NullOr(Day),
  id: Schema.String,
  list_id: Schema.String,
  notes: Schema.NullOr(Schema.String),
  title: Schema.String,
});

export const createTask = defineFunction({
  title: "Create a task (not offered)",
  ...writes,
  ...notOffered("Adds a task, as Google Calendar's Create, Task does."),
  id: "google-calendar::tasks::create",
  input: Schema.Struct({
    account,
    due: Schema.optionalKey(Day),
    list_id: Schema.optionalKey(Schema.String),
    notes: Schema.optionalKey(Schema.String),
    title: Schema.String.check(Schema.isMinLength(1)),
  }),
  onBehalf: "nobody_else",
  output: Task,
  refuses: "Tasks are Google Tasks, a separate API and scope.",
});

/** What the person approving each will read. They change nothing. */
export const describeRestoreEvent = describedBy(restoreEvent, restore);
export const describeProposeTime = describedBy(proposeTime, propose);
export const describeChangeOwner = describedBy(changeOwner, giveOver);
export const describeEmailGuests = describedBy(emailGuests, email);
export const describeCreateAppointmentSchedule = describedBy(
  createAppointmentSchedule,
  booking
);
export const describeSubscribeUrl = describedBy(subscribeUrl, subscribe);
