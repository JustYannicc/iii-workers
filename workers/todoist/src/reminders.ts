// The person's reminders. Changing and deleting one first reads whom it reminds: only the
// account's own person, as connect knows them, is ever affected here. Nothing here asks the person
// itself, since it reaches nobody else; a deletion is for good, so it carries a line to ask with.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription } from "person-approval";

import { heldTo, was } from "./approved.ts";
import {
  createReminder,
  deleteReminder,
  describeDeleteReminder,
  getReminder,
  listReminders,
  NotTheirReminder,
  OtherKindOfReminder,
  page,
  Reminder,
  updateReminder,
} from "./contracts.ts";
import { todoist } from "./service.ts";
import { saysDue } from "./when.ts";
import { fitted, plain, quoted } from "./words.ts";

// Todoist calls the task an item here.
const { task_id: _task, when: _when, ...kept } = Reminder.fields;
const ReminderAnswer = Schema.Struct({
  ...kept,
  item_id: Schema.String,
  notify_uid: Schema.String,
});

/** When a reminder goes off, as a person reads it. */
const saysWhen = ({ due, minute_offset }: typeof ReminderAnswer.Type) => {
  if (due === null) {
    const minutes = minute_offset ?? 0;
    return minutes === 0
      ? "when the task is due"
      : `${minutes} ${minutes === 1 ? "minute" : "minutes"} before the task is due`;
  }
  return saysDue(due);
};

const toReminder = (answer: typeof ReminderAnswer.Type) => {
  const { item_id, notify_uid: _who, ...reminder } = answer;
  return { ...reminder, task_id: item_id, when: saysWhen(answer) };
};

/** When it goes off as Todoist takes it: minutes before the task is due, or a time of its own. */
const whenOf = (input: {
  readonly due_date?: string;
  readonly due_string?: string;
  readonly minute_offset?: number;
}) => {
  const { due_date: date, due_string: string, minute_offset } = input;
  return {
    due:
      date === undefined && string === undefined
        ? undefined
        : given({ date, string }),
    minute_offset,
  };
};

const readReminder = (account: string | undefined, id: string) =>
  todoist
    .send({
      account,
      method: "GET",
      params: { reminder: id },
      path: "/api/v1/reminders/{reminder}",
    })
    .pipe(todoist.as(ReminderAnswer));

/** The reminder and the account it is the person's own in, or NotTheirReminder. */
const theirs = Effect.fnUntraced(function* theirs(
  named: string | undefined,
  id: string
) {
  const { account, identity } = yield* todoist.find(named);
  const reminder = yield* readReminder(account, id);
  return reminder.notify_uid === identity.id
    ? { account, reminder }
    : yield* new NotTheirReminder({ id });
});

export const listRemindersLive = implement(
  listReminders,
  ({ account, cursor, limit, task_id }) =>
    todoist
      .send({
        account,
        method: "GET",
        path: "/api/v1/reminders",
        query: { cursor, limit, task_id },
      })
      .pipe(
        todoist.as(page(ReminderAnswer)),
        Effect.map(({ next_cursor, results }) => ({
          next_cursor,
          reminders: results.map(toReminder),
        }))
      )
);

export const getReminderLive = implement(getReminder, ({ account, id }) =>
  readReminder(account, id).pipe(Effect.map(toReminder))
);

export const createReminderLive = implement(createReminder, (input) =>
  Effect.gen(function* creating() {
    const log = yield* EvlogLogger;
    const { account, is_urgent, task_id } = input;
    // Without notify_uid Todoist reminds whoever makes it: the person.
    const made = yield* todoist
      .send({
        account,
        body: given({
          ...whenOf(input),
          is_urgent,
          reminder_type:
            input.minute_offset === undefined ? "absolute" : "relative",
          task_id,
        }),
        method: "POST",
        path: "/api/v1/reminders",
      })
      .pipe(todoist.as(ReminderAnswer));
    log.set({ todoist: { reminder: made.id } });
    return toReminder(made);
  })
);

export const updateReminderLive = implement(updateReminder, (input) =>
  Effect.gen(function* updating() {
    const { due_date, due_string, id, is_urgent, minute_offset } = input;
    const { account, reminder } = yield* theirs(input.account, id);
    const other =
      reminder.type === "absolute" ? minute_offset : (due_date ?? due_string);
    if (other !== undefined) {
      return yield* new OtherKindOfReminder({ id, type: reminder.type });
    }
    const changed = yield* todoist
      .send({
        account,
        body: given({ ...whenOf(input), is_urgent }),
        method: "POST",
        params: { reminder: id },
        path: "/api/v1/reminders/{reminder}",
      })
      .pipe(todoist.as(ReminderAnswer));
    return {
      ...toReminder(changed),
      before: given({
        due: (due_date ?? due_string) === undefined ? undefined : reminder.due,
        is_urgent: was(input, "is_urgent", reminder.is_urgent),
        minute_offset: was(input, "minute_offset", reminder.minute_offset),
      }),
    };
  })
);

export const deleteReminderLive = implement(deleteReminder, (input) =>
  Effect.gen(function* deleting() {
    const { id, task_now, when_now } = input;
    const { account, reminder } = yield* theirs(input.account, id);
    const { content } = yield* todoist
      .send({
        account,
        method: "GET",
        params: { task: reminder.item_id },
        path: "/api/v1/tasks/{task}",
      })
      .pipe(todoist.as(Schema.Struct({ content: Schema.String })));
    yield* heldTo(
      "reminder",
      id,
      content === task_now && saysWhen(reminder) === when_now
    );
    yield* todoist.send({
      account,
      method: "DELETE",
      params: { reminder: id },
      path: "/api/v1/reminders/{reminder}",
    });
    return { id };
  })
);

/** What the person reads where the deployment asks before a deletion. */
export const describeDeleteReminderLive = implementDescription(
  describeDeleteReminder,
  ({ account, id, task_now, when_now }: typeof deleteReminder.input.Type) =>
    fitted(
      (most) =>
        `Delete your Todoist reminder of ${quoted(task_now, most)} for good; the task stays. It goes off ${plain(when_now, most)}`,
      account,
      id
    )
);

export const remindersLive = [
  listRemindersLive,
  getReminderLive,
  createReminderLive,
  updateReminderLive,
  deleteReminderLive,
  describeDeleteReminderLive,
] as const;
