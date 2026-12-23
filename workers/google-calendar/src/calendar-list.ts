import { given } from "connect/service";
// An account's list of calendars: which it has, shows, and in what colour, its default reminders
// and what Google emails about it.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { CalendarEntry, entryOf } from "./google-resources.ts";
import { PRIMARY, V3 } from "./google.ts";
import type { At } from "./google.ts";
import {
  addListEntry,
  getListEntry,
  removeListEntry,
  updateListEntry,
} from "./list-contracts.ts";
import { service } from "./service.ts";
import { takesAll } from "./takes.ts";
import { when } from "./when.ts";

const entryAt = (id: string): At => ({
  params: { id },
  path: `${V3}/users/me/calendarList/{id}`,
});

const logged = (what: string) =>
  Effect.gen(function* log() {
    (yield* EvlogLogger).set({ calendar_op: what });
  });

const lookOf = (input: {
  color?: string;
  hidden?: boolean;
  selected?: boolean;
  summary_override?: string;
  text_color?: string;
  default_reminders?: readonly { method: string; minutes: number }[];
  email_notifications?: readonly string[];
}) =>
  given({
    backgroundColor: input.color,
    defaultReminders: input.default_reminders,
    notificationSettings:
      input.email_notifications === undefined
        ? undefined
        : {
            notifications: input.email_notifications.map((type) => ({
              method: "email",
              type,
            })),
          },
    foregroundColor:
      input.text_color ?? (input.color === undefined ? undefined : "#000000"),
    hidden: input.hidden,
    selected: input.selected,
    summaryOverride: input.summary_override,
  });

const rgb = (input: { color?: string; text_color?: string }) =>
  input.color === undefined && input.text_color === undefined
    ? undefined
    : true;

const readEntry = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", ...entryAt(id) })
    .pipe(service.as(CalendarEntry));

export const getListEntryLive = implement(getListEntry, (input) =>
  readEntry(input.account, input.calendar_id ?? PRIMARY).pipe(
    Effect.map(entryOf)
  )
);

/** What the change replaces of the entry; nothing for a field it does not give. */
const replaced = (
  now: CalendarEntry,
  input: typeof updateListEntry.input.Type
) => {
  const shown = entryOf(now);
  // A new background sets the text's colour too.
  const recoloured = input.color ?? input.text_color;
  return given({
    color: when(recoloured !== undefined, now.backgroundColor),
    default_reminders: when(
      input.default_reminders !== undefined,
      shown.default_reminders
    ),
    email_notifications: when(
      input.email_notifications !== undefined,
      shown.email_notifications
    ),
    hidden: when(input.hidden !== undefined, shown.hidden),
    selected: when(input.selected !== undefined, shown.selected),
    summary_override: when(
      input.summary_override !== undefined,
      now.summaryOverride ?? ""
    ),
    text_color: when(recoloured !== undefined, now.foregroundColor),
  });
};

export const addListEntryLive = implement(addListEntry, (input) =>
  takesAll(addListEntry, input).pipe(
    Effect.andThen(logged("list-add")),
    Effect.andThen(
      service.send({
        account: input.account,
        body: { id: input.calendar_id, ...lookOf(input) },
        method: "POST",
        path: `${V3}/users/me/calendarList`,
        // Colours as #rrggbb; Google keeps them and sets colorId to the nearest of its own.
        query: { colorRgbFormat: rgb(input) },
      })
    ),
    service.as(CalendarEntry),
    Effect.map(entryOf)
  )
);

export const updateListEntryLive = implement(updateListEntry, (input) =>
  Effect.gen(function* update() {
    yield* takesAll(updateListEntry, input);
    yield* logged("list-update");
    const { account, calendar_id } = input;
    const now = yield* readEntry(account, calendar_id);
    const changed = yield* service
      .send({
        account,
        body: lookOf(input),
        method: "PATCH",
        ...entryAt(calendar_id),
        query: { colorRgbFormat: rgb(input) },
      })
      .pipe(service.as(CalendarEntry), Effect.map(entryOf));
    const before = replaced(now, input);
    return Object.keys(before).length === 0 ? changed : { ...changed, before };
  })
);

export const removeListEntryLive = implement(removeListEntry, (input) =>
  takesAll(removeListEntry, input).pipe(
    Effect.andThen(logged("list-remove")),
    Effect.andThen(
      service.send({
        account: input.account,
        method: "DELETE",
        ...entryAt(input.calendar_id),
      })
    ),
    Effect.as({ calendar_id: input.calendar_id })
  )
);
