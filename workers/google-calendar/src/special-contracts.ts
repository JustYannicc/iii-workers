// The kinds of event Google Calendar has beside a plain one: out of office, focus time, where a
// person works (each on the account's primary calendar), and birthdays.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeId } from "person-approval/contract";
import { asked } from "person-approval/line";

import {
  ASKS,
  describedBy,
  namesItsZone,
  publicCalendar,
  RunFailure,
  SendFailure,
} from "./asks.ts";
import { Reminder } from "./calendar-shapes.ts";
import {
  account,
  BadTimes,
  calendarId,
  SomebodyElsesPrimary,
  WriteFailure,
} from "./common.ts";
import { Event, EventTime, isReal, TimeZone } from "./shapes.ts";
import {
  decliningFocusLine,
  outOfOfficeLine,
  workingLocationLine,
} from "./special-lines.ts";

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

const summary = Schema.optionalKey(
  Schema.String.annotate({
    description: "The title, Google's own unless given.",
  })
);
const decline_message = Schema.optionalKey(
  Schema.String.annotate({
    description: "What a declined organizer is told.",
  })
);

const OUT = { id: "google-calendar::out-of-office::create" };
const OutInput = Schema.Struct({
  account,
  ...span,
  auto_decline: Schema.optionalKey(
    Schema.Literals(["none", "all", "new"]).annotate({
      description:
        "Decline invitations in that time: none, all of them (those already accepted too), or only new ones. none unless given.",
    })
  ),
  decline_message,
  public_calendar: publicCalendar,
  summary,
});
const away = asked(OutInput, outOfOfficeLine);
export const createOutOfOffice = defineFunction({
  title: "Set out of office",
  ...writes,
  ...OUT,
  approvalDescribe: describeId(OUT),
  description: `Marks the account out of office between two moments (not whole days) on its primary calendar, optionally declining invitations in that time with a message. Others are shown it, also when they write to the account. A Google Workspace feature. ${ASKS}`,
  error: Schema.Union([SendFailure, BadTimes]),
  input: away.input.check(namesItsZone),
  onBehalf: "sends",
  output: Event,
});

const chat_status = Schema.optionalKey(
  Schema.Literals(["available", "doNotDisturb"]).annotate({
    description: "The account's Google Chat status meanwhile.",
  })
);

export const createFocusTime = defineFunction({
  title: "Block time to focus",
  ...writes,
  description:
    "Blocks focus time between two times on the account's primary calendar, optionally muting Google Chat. A Google Workspace feature. Declining invitations and a calendar everyone on the internet can see fail with AsksFirst, making nothing: google-calendar::focus-time::create-declining does those, once the person approved it.",
  error: Schema.Union([RunFailure, BadTimes]),
  id: "google-calendar::focus-time::create",
  input: Schema.Struct({
    account,
    ...span,
    auto_decline: Schema.optionalKey(
      Schema.Literals(["none", "all", "new"]).annotate({
        description:
          "Only none is taken here: google-calendar::focus-time::create-declining declines invitations.",
      })
    ),
    chat_status,
    decline_message: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Not taken here: google-calendar::focus-time::create-declining tells organizers.",
      })
    ),
    summary,
  }),
  onBehalf: "nobody_else",
  output: Event,
});

const DECLINING = { id: "google-calendar::focus-time::create-declining" };
const DecliningInput = Schema.Struct({
  account,
  ...span,
  auto_decline: Schema.Literals(["none", "all", "new"]).annotate({
    description:
      "Decline invitations in that time: all of them (those already accepted too), only new ones, or none, for a calendar everyone on the internet can see.",
  }),
  chat_status,
  decline_message,
  public_calendar: publicCalendar,
  summary,
});
const focus = asked(DecliningInput, decliningFocusLine);
export const createDecliningFocusTime = defineFunction({
  title: "Block time to focus and decline others",
  ...writes,
  ...DECLINING,
  approvalDescribe: describeId(DECLINING),
  description: `Blocks focus time on the account's primary calendar and declines invitations in that time, whose organizers are told; or blocks it in a calendar everyone on the internet can see. A Google Workspace feature. ${ASKS}`,
  error: Schema.Union([SendFailure, BadTimes]),
  input: focus.input.check(namesItsZone),
  onBehalf: "sends",
  output: Event,
});

export const createBirthday = defineFunction({
  title: "Add a birthday",
  ...writes,
  description:
    "Adds a birthday to a Google Calendar: a yearly all-day event, private and shown as free, as Google Calendar keeps birthdays. One on 29 February falls on the last day of February in other years. Somebody else's primary calendar fails with SomebodyElsesPrimary, adding nothing: no function adds a birthday there.",
  error: Schema.Union([WriteFailure, SomebodyElsesPrimary]),
  id: "google-calendar::birthdays::create",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    color_id: Schema.optionalKey(Schema.String),
    date: Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
      isReal
    ).annotate({
      description:
        "The birthday, in the year it is first shown, such as 2026-12-09.",
    }),
    reminders: Schema.optionalKey(
      Schema.Array(Reminder).check(Schema.isMaxLength(5))
    ),
    summary: Schema.String.annotate({ description: "Such as Ada's birthday." }),
  }),
  onBehalf: "nobody_else",
  output: Event,
});

const LOCATION = { id: "google-calendar::working-location::set" };
const LocationInput = Schema.Struct({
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
  public_calendar: publicCalendar,
  where: Schema.Literals(["home", "office", "elsewhere"]),
});
const location = asked(LocationInput, workingLocationLine);
export const setWorkingLocation = defineFunction({
  title: "Set where you work",
  ...writes,
  ...LOCATION,
  approvalDescribe: describeId(LOCATION),
  description: `Says where the account works on a day or for some hours: at home, at an office, or elsewhere, as Google Calendar's working location shows it, to everyone with access to its calendar. ${ASKS}`,
  error: Schema.Union([SendFailure, BadTimes]),
  input: location.input.check(
    namesItsZone,
    Schema.makeFilter(({ building_id, label, where }) =>
      (building_id === undefined || where === "office") &&
      (label === undefined || where !== "home")
        ? true
        : "home takes no label, and only an office a building_id"
    )
  ),
  onBehalf: "sends",
  output: Event,
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeOutOfOffice = describedBy(createOutOfOffice, away);
export const describeDecliningFocusTime = describedBy(
  createDecliningFocusTime,
  focus
);
export const describeWorkingLocation = describedBy(
  setWorkingLocation,
  location
);
