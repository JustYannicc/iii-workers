// The account's list of calendars: which it has, shows, and in what colour. Nobody else sees it.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { HANDS_BACK } from "./asks.ts";
import { ListEntry, Notification, Reminder } from "./calendar-shapes.ts";
import { account, calendarId, Failure, WriteFailure } from "./common.ts";
import { CalendarId } from "./shapes.ts";

const which = CalendarId.annotate({
  description: "The calendar's id, from google-calendar::calendars::list.",
});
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
    "Adds a calendar the account may see already, such as a colleague's or a shared one, to its list in Google Calendar. It asks nobody for access: a calendar that is not shared with the account fails.",
  error: WriteFailure,
  id: "google-calendar::calendar-list::add",
  input: Schema.Struct({ account, calendar_id: which, ...look }),
  onBehalf: "nobody_else",
  output: ListEntry,
});

export const updateListEntry = defineFunction({
  ...writes,
  description: `Changes how a calendar shows in the account's list, for this account alone: shown, hidden, its colour or name, its default reminders and what Google emails the account about; only the fields given change. ${HANDS_BACK}`,
  error: WriteFailure,
  id: "google-calendar::calendar-list::update",
  input: Schema.Struct({ account, calendar_id: which, ...look }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...ListEntry.fields,
    before: Schema.optionalKey(
      Schema.Struct({
        color: Schema.optionalKey(Schema.String),
        default_reminders: Schema.optionalKey(Schema.Array(Reminder)),
        email_notifications: Schema.optionalKey(Schema.Array(Notification)),
        hidden: Schema.optionalKey(Schema.Boolean),
        selected: Schema.optionalKey(Schema.Boolean),
        summary_override: Schema.optionalKey(Schema.String),
        text_color: Schema.optionalKey(Schema.String),
      }).annotate({
        description:
          "What this call replaced, as it was just before: give it back to google-calendar::calendar-list::update to undo it.",
      })
    ),
  }),
});

export const removeListEntry = defineFunction({
  ...writes,
  description:
    "Takes a calendar someone else owns off the account's list, as Google Calendar's Unsubscribe does. The calendar stays, but the account may not find it again unless its owner shares it anew: google-calendar::calendar-list::update with hidden puts it out of sight instead, which can be undone.",
  error: WriteFailure,
  id: "google-calendar::calendar-list::remove",
  input: Schema.Struct({ account, calendar_id: which }),
  output: Removed,
});
