// Calendars themselves (their name, place and time zone, made and deleted) and an account's list
// of them (which it has, shows, and in what colour).
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  CalendarInfo,
  ListEntry,
  Notification,
  Reminder,
  WorkingHours,
} from "./calendar-shapes.ts";
import { account, calendarId, Failure } from "./common.ts";
import { CalendarId, Email, TimeZone } from "./shapes.ts";

const which = CalendarId.annotate({
  description: "The calendar's id, from google-calendar::calendars::list.",
});

const about = {
  description: Schema.optionalKey(Schema.String),
  location: Schema.optionalKey(Schema.String),
  time_zone: Schema.optionalKey(TimeZone),
};

const Removed = Schema.Struct({ calendar_id: Schema.String });

const Color = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/u));
const look = {
  default_reminders: Schema.optionalKey(
    Schema.Array(Reminder).check(Schema.isMaxLength(5)).annotate({
      description: "The reminders its new events get; [] for none.",
    })
  ),
  email_notifications: Schema.optionalKey(
    Schema.Array(Notification).annotate({
      description:
        "What Google emails the account about, in place of what it does: eventCreation, eventChange, eventCancellation, eventResponse, agenda (the morning agenda); [] for nothing.",
    })
  ),
  color: Schema.optionalKey(
    Color.annotate({ description: "Its colour, as #rrggbb." })
  ),
  hidden: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Hide it from the list." })
  ),
  selected: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Show its events." })
  ),
  summary_override: Schema.optionalKey(
    Schema.String.annotate({
      description: "A name for this account only, in place of the calendar's.",
    })
  ),
  text_color: Schema.optionalKey(
    Color.annotate({
      description:
        "The colour of its text, as #rrggbb; #000000 when only color is given.",
    })
  ),
};

export const getCalendar = defineFunction({
  ...reads,
  description:
    "Reads a calendar itself: its name, description, place, time zone and, for a secondary calendar, who owns it.",
  error: Failure,
  id: "google-calendar::calendars::get",
  input: Schema.Struct({ account, calendar_id: calendarId }),
  output: CalendarInfo,
});

export const createCalendar = defineFunction({
  ...writes,
  description:
    "Makes a new secondary calendar owned by the account, and adds it to its list.",
  error: Failure,
  id: "google-calendar::calendars::create",
  input: Schema.Struct({ account, summary: Schema.String, ...about }),
  output: CalendarInfo,
});

export const updateCalendar = defineFunction({
  ...writes,
  description:
    "Changes a calendar for everyone who has it: its name, description, place, time zone, event labels, or (primary calendar of a Workspace account) working hours. Only the fields given change.",
  error: Failure,
  id: "google-calendar::calendars::update",
  input: Schema.Struct({
    account,
    calendar_id: which,
    event_labels: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          color: Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/u)),
          id: Schema.optionalKey(
            Schema.String.annotate({ description: "To keep a label, its id." })
          ),
          name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(50))),
        })
      )
        .check(Schema.isMaxLength(200))
        .annotate({
          description:
            "The calendar's event labels, in place of the ones it has; a label left out is removed.",
        })
    ),
    summary: Schema.optionalKey(Schema.String),
    working_hours: Schema.optionalKey(
      WorkingHours.annotate({
        description:
          "When the account works, whole; a Workspace account's primary calendar only.",
      })
    ),
    ...about,
  }),
  output: CalendarInfo,
});

export const deleteCalendar = defineFunction({
  ...writes,
  description:
    "Deletes a secondary calendar and every event in it, for everyone who has it. It cannot be undone. A primary calendar cannot be deleted (see google-calendar::calendars::clear).",
  error: Failure,
  id: "google-calendar::calendars::delete",
  input: Schema.Struct({ account, calendar_id: which }),
  output: Removed,
});

export const clearCalendar = defineFunction({
  ...writes,
  description:
    "Deletes every event of the account's primary calendar. It cannot be undone.",
  error: Failure,
  id: "google-calendar::calendars::clear",
  input: Schema.Struct({ account }),
  output: Removed,
});

export const transferCalendar = defineFunction({
  ...writes,
  description:
    "Gives a secondary calendar to another person of the same Google Workspace organization, who becomes its owner. Only a Workspace administrator with the Manage Calendars privilege may.",
  error: Failure,
  id: "google-calendar::calendars::transfer",
  input: Schema.Struct({
    account,
    calendar_id: which,
    new_owner: Email.annotate({ description: "The new owner's address." }),
  }),
  output: Schema.Struct({
    calendar_id: Schema.String,
    new_owner: Schema.String,
  }),
});

export const getListEntry = defineFunction({
  ...reads,
  description:
    "Reads one calendar as it is in the account's list: whether it is shown or hidden, its colour, the account's access.",
  error: Failure,
  id: "google-calendar::calendar-list::get",
  input: Schema.Struct({ account, calendar_id: calendarId }),
  output: ListEntry,
});

export const addListEntry = defineFunction({
  ...writes,
  description:
    "Adds a calendar the account may see, such as a colleague's or a shared one, to its list in Google Calendar.",
  error: Failure,
  id: "google-calendar::calendar-list::add",
  input: Schema.Struct({ account, calendar_id: which, ...look }),
  output: ListEntry,
});

export const updateListEntry = defineFunction({
  ...writes,
  description:
    "Changes how a calendar shows in the account's list: shown, hidden, its colour or its name for this account; only the fields given change.",
  error: Failure,
  id: "google-calendar::calendar-list::update",
  input: Schema.Struct({ account, calendar_id: which, ...look }),
  output: ListEntry,
});

export const removeListEntry = defineFunction({
  ...writes,
  description:
    "Takes a calendar off the account's list. The calendar and its events stay; google-calendar::calendar-list::add brings it back.",
  error: Failure,
  id: "google-calendar::calendar-list::remove",
  input: Schema.Struct({ account, calendar_id: which }),
  output: Removed,
});
