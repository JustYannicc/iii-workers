// The kinds of event Google Calendar has beside a plain one: out of office, focus time, where a
// person works (each on the account's primary calendar), and birthdays.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { Reminder } from "./calendar-shapes.ts";
import { account, BadTimes, calendarId, Failure } from "./common.ts";
import { Event, EventTime, TimeZone } from "./shapes.ts";

const span = {
  end: EventTime,
  start: EventTime,
  time_zone: Schema.optionalKey(
    TimeZone.annotate({
      description:
        "The time zone local times are in; the calendar's own unless given.",
    })
  ),
};

const declining = {
  auto_decline: Schema.optionalKey(
    Schema.Literals(["none", "all", "new"]).annotate({
      description:
        "Decline invitations in that time: none, all of them (those already accepted too), or only new ones. none unless given.",
    })
  ),
  decline_message: Schema.optionalKey(
    Schema.String.annotate({
      description: "What a declined organizer is told.",
    })
  ),
  summary: Schema.optionalKey(
    Schema.String.annotate({
      description: "The title, Google's own unless given.",
    })
  ),
};

export const createOutOfOffice = defineFunction({
  ...writes,
  description:
    "Marks the account out of office between two moments (not whole days) on its primary calendar, optionally declining invitations in that time with a message. A Google Workspace feature.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::out-of-office::create",
  input: Schema.Struct({ account, ...span, ...declining }),
  output: Event,
});

export const createFocusTime = defineFunction({
  ...writes,
  description:
    "Blocks focus time between two times on the account's primary calendar, optionally declining invitations and muting Google Chat. A Google Workspace feature.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::focus-time::create",
  input: Schema.Struct({
    account,
    ...span,
    ...declining,
    chat_status: Schema.optionalKey(
      Schema.Literals(["available", "doNotDisturb"]).annotate({
        description: "The account's Google Chat status meanwhile.",
      })
    ),
  }),
  output: Event,
});

export const createBirthday = defineFunction({
  ...writes,
  description:
    "Adds a birthday to a Google Calendar: a yearly all-day event, private and shown as free, as Google Calendar keeps birthdays. One on 29 February falls on the last day of February in other years.",
  error: Failure,
  id: "google-calendar::birthdays::create",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    color_id: Schema.optionalKey(Schema.String),
    date: Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)
    ).annotate({
      description:
        "The birthday, in the year it is first shown, such as 2026-12-09.",
    }),
    reminders: Schema.optionalKey(
      Schema.Array(Reminder).check(Schema.isMaxLength(5))
    ),
    summary: Schema.String.annotate({ description: "Such as Ada's birthday." }),
  }),
  output: Event,
});

export const setWorkingLocation = defineFunction({
  ...writes,
  description:
    "Says where the account works on a day or for some hours: at home, at an office, or elsewhere, as Google Calendar's working location shows it.",
  error: Schema.Union([Failure, BadTimes]),
  id: "google-calendar::working-location::set",
  input: Schema.Struct({
    account,
    ...span,
    building_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "For an office: the building's id in the organization's resources.",
      })
    ),
    label: Schema.optionalKey(
      Schema.String.annotate({
        description: "For an office or elsewhere: the name to show.",
      })
    ),
    where: Schema.Literals(["home", "office", "elsewhere"]),
  }),
  output: Event,
});
