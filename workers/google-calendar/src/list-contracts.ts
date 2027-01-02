// The account's list of calendars: which it has, shows, and in what colour. Nobody else sees it.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeId } from "person-approval/contract";
import { asked } from "person-approval/line";

import { ASKS, describedBy, HANDS_BACK, SendFailure } from "./asks.ts";
import { removeFromListLine } from "./calendar-lines.ts";
import {
  ApiListEntry,
  ListEntry,
  Notification,
  Reminder,
} from "./calendar-shapes.ts";
import {
  account,
  calendarId,
  ToolReadFailure,
  OnOwnersList,
  WriteFailure,
} from "./common.ts";
import { CalendarId } from "./shapes.ts";

const which = CalendarId.annotate({
  description: "The calendar's id, from google-calendar::calendars::list.",
});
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

/** How the list showed a calendar, in the fields that set it. */
const LookNow = Schema.Struct({
  color: Schema.optionalKey(Schema.String),
  default_reminders: Schema.optionalKey(Schema.Array(Reminder)),
  email_notifications: Schema.optionalKey(Schema.Array(Notification)),
  hidden: Schema.optionalKey(Schema.Boolean),
  selected: Schema.optionalKey(Schema.Boolean),
  summary_override: Schema.optionalKey(Schema.String),
  text_color: Schema.optionalKey(Schema.String),
});

export const getListEntry = defineFunction({
  title: "Show how a calendar appears in the list",
  ...reads,
  description:
    "Reads one calendar from the account's list. Give its address on Google's tools, which leave list settings and access unknown.",
  error: ToolReadFailure,
  id: "google-calendar::calendar-list::get",
  input: Schema.Struct({ account, calendar_id: calendarId }),
  output: ListEntry,
});

export const addListEntry = defineFunction({
  title: "Add a calendar to the list",
  ...writes,
  description:
    "Adds a calendar the account may see already, such as a colleague's or a shared one, to its list in Google Calendar. It asks nobody for access: one the account may not see fails.",
  error: WriteFailure,
  id: "google-calendar::calendar-list::add",
  input: Schema.Struct({ account, calendar_id: which, ...look }),
  onBehalf: "nobody_else",
  output: ApiListEntry,
});

export const updateListEntry = defineFunction({
  title: "Change how a calendar appears",
  ...writes,
  description: `Changes how a calendar shows in the account's list, for this account alone: shown, hidden, its colour or name, its default reminders and what Google emails the account about; only the fields given change. ${HANDS_BACK}`,
  error: WriteFailure,
  id: "google-calendar::calendar-list::update",
  input: Schema.Struct({ account, calendar_id: which, ...look }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...ApiListEntry.fields,
    before: Schema.optionalKey(
      LookNow.annotate({
        description:
          "What this call replaced, as it was just before: give it back to google-calendar::calendar-list::update to undo it.",
      })
    ),
  }),
});

const REMOVE = { id: "google-calendar::calendar-list::remove" };
const RemoveInput = Schema.Struct({
  account,
  calendar_id: which,
  name_now: Schema.String.annotate({
    description:
      "What the list calls it: its summary in google-calendar::calendars::list, the account's own name for it when it has one. The person reads it when approving, and nothing changes when it is called otherwise.",
  }),
});
const remove = asked(RemoveInput, removeFromListLine);
export const removeListEntry = defineFunction({
  title: "Take a calendar off the list",
  ...writes,
  ...REMOVE,
  approvalDescribe: describeId(REMOVE),
  description: `Takes a calendar someone else owns off the account's list, as Google Calendar's Unsubscribe does. The calendar stays, but the account may not find it again unless its owner shares it anew. google-calendar::calendar-list::update with hidden puts it out of sight just as well, asks nobody and can be undone: use that unless the person wants it gone. Google takes no calendar off its owner's list, so the account's own fail with OnOwnersList. ${ASKS}`,
  error: Schema.Union([SendFailure, OnOwnersList]),
  input: remove.input,
  onBehalf: "deletes_for_good",
  output: Schema.Struct({
    before: LookNow.annotate({
      description:
        "How the list showed it: give it with the calendar_id to google-calendar::calendar-list::add, which works only if the account may still see the calendar. Its place in the list is not in it, since Google's API does not say it.",
    }),
    calendar_id: Schema.String,
  }),
});

/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeRemoveListEntry = describedBy(removeListEntry, remove);
