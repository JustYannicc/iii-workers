/* oxlint-disable max-classes-per-file -- the two ways a change of a reminder is refused, one tagged class each. */
// Reminders the person gets about a task. Todoist can also remind someone else in a shared
// project: none is made here, and one that goes to someone else is neither changed nor deleted, so
// nothing here reaches anybody but the person. Deleting one asks them first, since it is for good.
import { Id } from "connect/service";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import {
  approvalLine,
  asked,
  cutName,
  line,
  takesOnly,
} from "person-approval/line";

import {
  account,
  ById,
  cursor,
  Done,
  DUE_BACK,
  Failure,
  HANDS_BACK,
  limit,
  nameNow,
  optional,
  replaced,
  SendFailure,
} from "./fields.ts";
import { NextCursor, Reminder } from "./shapes.ts";

/** The reminder goes to someone else the project is shared with. Nothing was changed. */
export class NotTheirReminder extends Schema.TaggedError<NotTheirReminder>()(
  "NotTheirReminder",
  { id: Schema.String }
) {
  override get message() {
    return `The reminder ${this.id} goes to someone else in a shared project, so it was left as it is. The person can change it in Todoist.`;
  }
}

/** A reminder keeps its kind: one at a set time takes no minutes before the task, nor the other way. */
export class OtherKindOfReminder extends Schema.TaggedError<OtherKindOfReminder>()(
  "OtherKindOfReminder",
  { id: Schema.String, type: Reminder.fields.type }
) {
  override get message() {
    const takes =
      this.type === "absolute"
        ? "goes off at a set time, so it takes due_date or due_string"
        : "goes off some minutes before its task is due, so it takes minute_offset";
    return `The reminder ${this.id} ${takes}. Nothing was changed. For the other kind, make a new one and delete this one.`;
  }
}

const when = {
  due_date: optional(
    Schema.String.check(
      Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?$/u)
    ),
    "Goes off at this date and time, such as 2026-12-24T09:00:00, in the person's own time zone, or in UTC when it ends in Z. Todoist takes no other offset."
  ),
  due_string: optional(
    Schema.NonEmptyString,
    "Goes off then, as a person would write it: tomorrow at 9am."
  ),
  minute_offset: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    "Goes off this many minutes before the task is due; the task needs a due time."
  ),
};

/** The ways to say when, of which a reminder has one. */
const timesGiven = (input: {
  readonly due_date?: string;
  readonly due_string?: string;
  readonly minute_offset?: number;
}) =>
  [input.due_date, input.due_string, input.minute_offset].filter(
    (value) => value !== undefined
  ).length;

export const listReminders = defineFunction({
  title: "List reminders",
  description:
    "Lists the reminders of a Todoist account, of one task or of all of them. Reminders at a place are not among them.",
  error: Failure,
  id: "todoist::reminders::list",
  input: Schema.Struct({
    account,
    cursor,
    limit,
    task_id: optional(Id, "Only reminders of this task."),
  }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    reminders: Schema.Array(Reminder),
  }),
  readOnly: true,
});

export const getReminder = defineFunction({
  title: "Show a reminder",
  description: "Reads one reminder of a Todoist account by its id.",
  error: Failure,
  id: "todoist::reminders::get",
  input: ById,
  output: Reminder,
  readOnly: true,
});

export const createReminder = defineFunction({
  title: "Set a reminder",
  description:
    "Reminds the person of a task in a Todoist account: give exactly one of minute_offset, due_date and due_string. Todoist refuses with 403 what the person's plan does not include.",
  error: Failure,
  id: "todoist::reminders::create",
  input: takesOnly(
    Schema.Struct({
      ...when,
      account,
      is_urgent: optional(
        Schema.Boolean,
        "Whether it goes off as an alarm; not unless given."
      ),
      task_id: Id,
    })
  ).check(
    Schema.makeFilter((input) =>
      timesGiven(input) === 1
        ? true
        : "give exactly one of minute_offset, due_date and due_string"
    )
  ),
  onBehalf: "nobody_else",
  output: Reminder,
});

export const updateReminder = defineFunction({
  title: "Change a reminder",
  description: `Changes when one of the person's reminders in a Todoist account goes off, or whether it is an alarm: minute_offset for a relative one, due_date or due_string for an absolute one, as its type says. One that reminds someone else is left alone. ${HANDS_BACK}`,
  error: Schema.Union([Failure, NotTheirReminder, OtherKindOfReminder]),
  id: "todoist::reminders::update",
  input: takesOnly(
    Schema.Struct({
      ...when,
      account,
      id: Id,
      is_urgent: optional(Schema.Boolean, "Whether it goes off as an alarm."),
    })
  ).check(
    Schema.makeFilter((input) => {
      const times = timesGiven(input);
      return times === 1 || (times === 0 && input.is_urgent !== undefined)
        ? true
        : "give is_urgent, or one of minute_offset, due_date and due_string";
    })
  ),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Reminder.fields,
    before: replaced({
      due: optional(
        Reminder.fields.due,
        `When it went off, for one at a set time. ${DUE_BACK}`
      ),
      is_urgent: Schema.optionalKey(Schema.Boolean),
      minute_offset: Schema.optionalKey(Reminder.fields.minute_offset),
    }),
  }),
});

/** What a deletion takes, and the line the person approving it reads. */
export const reminderDeletion = asked(
  Schema.Struct({
    ...ById.fields,
    task_now: nameNow("task"),
    when_now: Schema.NonEmptyString.annotate({
      description:
        "When it goes off, exactly as when of todoist::reminders::get says it. The person reads it when asked, and nothing changes when it is another time.",
    }),
  }),
  ({ account: of, id, task_now, when_now }) =>
    approvalLine(
      line`Delete your Todoist reminder of ${cutName(task_now)} for good; the task stays. It goes off ${cutName(when_now)}`,
      { account: of, id }
    )
);

export const deleteReminder = defineFunction({
  title: "Delete a reminder",
  approvalDescribe: describeId({ id: "todoist::reminders::delete" }),
  description:
    "Deletes one of the person's reminders in a Todoist account for good, once they approved exactly this call; the task stays. One that reminds someone else is left alone.",
  error: Schema.Union([SendFailure, NotTheirReminder]),
  id: "todoist::reminders::delete",
  input: reminderDeletion.input,
  onBehalf: "deletes_for_good",
  output: Done,
});

/** What the person approving a deletion reads; it changes nothing. */
export const describeDeleteReminder = describeContract({
  ...deleteReminder,
  input: reminderDeletion.described,
});
