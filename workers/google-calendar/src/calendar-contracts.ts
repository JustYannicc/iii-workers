// Calendars themselves: their name, place, time zone, labels and working hours, made, changed,
// deleted and given away.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeId } from "person-approval/contract";
import { asked } from "person-approval/line";

import {
  ASKS,
  changesSomething,
  describedBy,
  HANDS_BACK,
  nameNow,
  publicCalendar,
  RunFailure,
  SendFailure,
} from "./asks.ts";
import {
  clearLine,
  deleteCalendarLine,
  transferLine,
  updateCalendarLine,
} from "./calendar-lines.ts";
import { CalendarInfo, WorkingHours } from "./calendar-shapes.ts";
import {
  ToolReadFailure,
  account,
  calendarId,
  WriteFailure,
} from "./common.ts";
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
export const getCalendar = defineFunction({
  title: "Show a calendar's details",
  ...reads,
  description:
    "Reads a calendar itself: its name, description, place, time zone and, for a secondary calendar, who owns it.",
  error: ToolReadFailure,
  id: "google-calendar::calendars::get",
  input: Schema.Struct({ account, calendar_id: calendarId }),
  output: CalendarInfo,
});

export const createCalendar = defineFunction({
  title: "Create a calendar",
  ...writes,
  description:
    "Makes a new secondary calendar owned by the account, and adds it to its list.",
  error: WriteFailure,
  id: "google-calendar::calendars::create",
  input: Schema.Struct({ account, summary: Schema.String, ...about }),
  onBehalf: "nobody_else",
  output: CalendarInfo,
});

const label = {
  color: Schema.optionalKey(
    Color.annotate({
      description: "Its colour; left out only for a label that stays as it is.",
    })
  ),
  id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The id of a label the calendar has: alone to keep it as it is, with color and name to change it. None for a new one.",
    })
  ),
  name: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(50)).annotate({
      description: "Its name; none when color is given without one.",
    })
  ),
};

/** Two entries for one label: nobody could say which of them holds. */
const eachOnce = Schema.makeFilter(
  (labels: readonly { readonly id?: string }[]) => {
    const ids = labels.flatMap(({ id }) => id ?? []);
    return new Set(ids).size === ids.length ? true : "name each label id once";
  }
);

/** A label is kept by its id alone, or given whole. */
const isKeptOrWhole = Schema.makeFilter(
  ({
    color,
    id,
    name,
  }: {
    readonly color?: string;
    readonly id?: string;
    readonly name?: string;
  }) =>
    color !== undefined || (id !== undefined && name === undefined)
      ? true
      : "give a label's id alone to keep it, or its color, and its name if it has one"
);

const labels = <S extends Schema.Codec<{ readonly id?: string }, unknown>>(
  each: S
) =>
  Schema.optionalKey(
    Schema.Array(each).check(Schema.isMaxLength(200), eachOnce).annotate({
      description:
        "The calendar's event labels, in place of the ones it has; a label left out is taken off every event that has it.",
    })
  );

const changeable = {
  ...about,
  summary: Schema.optionalKey(Schema.String),
  time_zone: Schema.optionalKey(
    Schema.NullOr(TimeZone).annotate({
      description: "Its time zone; null for none.",
    })
  ),
};

export const updateCalendar = defineFunction({
  title: "Change a calendar",
  ...writes,
  description: `Changes a calendar for everyone who has it: its name, description, place, time zone or event labels. Only the fields given change. ${HANDS_BACK} Leaving out a label, or any labels when Google does not say which it has, working hours, somebody else's primary calendar, and one everyone on the internet can see fail with AsksFirst, changing nothing: google-calendar::calendars::update-any does those, once the person approved it.`,
  error: RunFailure,
  id: "google-calendar::calendars::update",
  input: Schema.Struct({
    account,
    calendar_id: which,
    ...changeable,
    event_labels: labels(Schema.Struct(label).check(isKeptOrWhole)),
    working_hours: Schema.optionalKey(
      WorkingHours.annotate({
        description:
          "Not taken here: google-calendar::calendars::update-any sets them.",
      })
    ),
  }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...CalendarInfo.fields,
    before: Schema.optionalKey(
      Schema.Struct({
        description: Schema.optionalKey(Schema.String),
        event_labels: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              color: Schema.String,
              id: Schema.String,
              name: Schema.optionalKey(Schema.String),
            })
          )
        ),
        location: Schema.optionalKey(Schema.String),
        summary: Schema.optionalKey(Schema.String),
        time_zone: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }).annotate({
        description:
          "What this call replaced, as it was just before: give it back to google-calendar::calendars::update to undo it. To take off a label this call added, google-calendar::calendars::update-any, which asks the person, takes event_labels back as their ids alone, each { id }: a color and name there need name_now, so give those only for a label this call changed.",
      })
    ),
  }),
});

const UPDATE = { id: "google-calendar::calendars::update-any" };
const UpdateInput = Schema.Struct({
  account,
  calendar_id: which,
  calendar_name: nameNow,
  ...changeable,
  event_labels: labels(
    Schema.Struct({
      ...label,
      name_now: Schema.optionalKey(
        Schema.NullOr(Schema.String).annotate({
          description:
            "What a label that changes is called now, null when it has no name: give it exactly with id and color. The person reads it when approving, and nothing changes when it is called otherwise.",
        })
      ),
    }).check(
      isKeptOrWhole,
      Schema.makeFilter(({ color, id, name_now }) =>
        (name_now !== undefined) === (color !== undefined && id !== undefined)
          ? true
          : "give name_now with a label's id and color, and only then"
      )
    )
  ),
  labels_gone: Schema.NullOr(Schema.Array(Schema.String)).annotate({
    description:
      "The names of the labels event_labels leaves out, a label's colour when it has no name; [] for none, and when event_labels is not given; null when google-calendar::calendars::get gives labels_known false. The person reads them when approving, and nothing changes when they are others.",
  }),
  public_calendar: publicCalendar,
  working_hours: Schema.optionalKey(
    WorkingHours.annotate({
      description:
        "When the account works, whole; a Workspace account's primary calendar only. Others see when the person is available.",
    })
  ),
});
const update = asked(UpdateInput, updateCalendarLine);
export const updateAnyCalendar = defineFunction({
  title: "Change a calendar others use",
  ...writes,
  ...UPDATE,
  approvalDescribe: describeId(UPDATE),
  description: `Changes a calendar where google-calendar::calendars::update refuses: takes labels off it and off every event that has them, sets the account's working hours, or changes somebody else's primary calendar or one everyone on the internet can see. ${ASKS}`,
  error: SendFailure,
  input: update.input.check(
    changesSomething(
      "description",
      "event_labels",
      "location",
      "summary",
      "time_zone",
      "working_hours"
    )
  ),
  onBehalf: "sends",
  output: CalendarInfo,
});

const called_so_now = Schema.optionalKey(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)).annotate({
    description:
      "How many calendars of the account's list are called that, this one counted: those of google-calendar::calendars::list, hidden ones too, whose calendar_name or summary is this name, capitals aside. Left out when no other is. The person reads it when approving, and nothing changes when it is otherwise.",
  })
);

const DELETE = { id: "google-calendar::calendars::delete" };
const DeleteInput = Schema.Struct({
  account,
  calendar_id: which,
  calendar_name: nameNow,
  called_so_now,
});
const remove = asked(DeleteInput, deleteCalendarLine);
export const deleteCalendar = defineFunction({
  title: "Delete a calendar",
  ...writes,
  ...DELETE,
  approvalDescribe: describeId(DELETE),
  description: `Deletes a secondary calendar and every event in it, for everyone who has it. Only its owner may (data_owner of google-calendar::calendars::get). It cannot be undone; google-calendar::calendar-list::update with hidden puts one out of sight instead. A primary calendar cannot be deleted (see google-calendar::calendars::clear). ${ASKS}`,
  error: SendFailure,
  input: remove.input,
  onBehalf: "sends",
  output: Removed,
});

const CLEAR = { id: "google-calendar::calendars::clear" };
const ClearInput = Schema.Struct({
  account,
  address_now: Email.annotate({
    description:
      "The primary calendar's address: id of google-calendar::calendars::get without calendar_id. The person reads it when approving, and nothing is deleted when it is another.",
  }),
  calendar_name: nameNow,
});
const clear = asked(ClearInput, clearLine);
export const clearCalendar = defineFunction({
  title: "Delete every event in the main calendar",
  ...writes,
  ...CLEAR,
  approvalDescribe: describeId(CLEAR),
  description: `Deletes every event of the account's primary calendar, those with guests included. It cannot be undone. ${ASKS}`,
  error: SendFailure,
  input: clear.input,
  onBehalf: "sends",
  output: Removed,
});

const TRANSFER = { id: "google-calendar::calendars::transfer" };
const TransferInput = Schema.Struct({
  account,
  calendar_id: which,
  calendar_name: nameNow,
  called_so_now,
  new_owner: Email.annotate({ description: "The new owner's address." }),
  owner_now: Email.annotate({
    description:
      "Who owns it now: data_owner of google-calendar::calendars::get. The person reads it when approving, and nothing changes when it is someone else.",
  }),
});
const transfer = asked(TransferInput, transferLine);
export const transferCalendar = defineFunction({
  title: "Give a calendar to someone else",
  ...writes,
  ...TRANSFER,
  approvalDescribe: describeId(TRANSFER),
  description: `Gives a secondary calendar to another person of the same Google Workspace organization, who becomes its owner. Only a Workspace administrator with the Manage Calendars privilege may, and the account has to be able to read the calendar. ${ASKS}`,
  error: SendFailure,
  input: transfer.input,
  onBehalf: "sends",
  output: Schema.Struct({
    calendar_id: Schema.String,
    new_owner: Schema.String,
  }),
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeUpdateCalendarAny = describedBy(updateAnyCalendar, update);
export const describeDeleteCalendar = describedBy(deleteCalendar, remove);
export const describeClearCalendar = describedBy(clearCalendar, clear);
export const describeTransferCalendar = describedBy(transferCalendar, transfer);
