// What a person can read in Google Calendar that Google's API does not offer. Each has its function
// already, with the input and output it will keep: today it fails with NeedsAnotherRoute, naming
// the route planned for it.
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { account, calendarId, notOffered, notOfferedTimes } from "./common.ts";
import { Day, Task } from "./planned-contracts.ts";
import { CalendarId, Instant } from "./shapes.ts";

export const secretAddress = defineFunction({
  title: "Show the secret address (not offered)",
  ...reads,
  ...notOffered("Reads a calendar's secret iCal address (Integrate calendar)."),
  id: "google-calendar::calendars::secret-address",
  input: Schema.Struct({ account, calendar_id: calendarId }),
  output: Schema.Struct({
    secret_ical_url: Schema.String.annotate({
      description:
        "Opens every event of the calendar to anyone holding it, without signing in.",
    }),
  }),
  returnsCredential:
    "A person adding their own calendar to another app: the address opens all its events without signing in.",
});

export const printCalendar = defineFunction({
  title: "Print a calendar (not offered)",
  ...reads,
  ...notOfferedTimes(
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
  title: "List rooms (not offered)",
  ...reads,
  ...notOfferedTimes(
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

export const listTasks = defineFunction({
  title: "List tasks (not offered)",
  ...reads,
  ...notOffered("Lists the tasks Google Calendar shows, from Google Tasks."),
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
