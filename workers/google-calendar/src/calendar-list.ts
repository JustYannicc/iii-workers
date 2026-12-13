import { given } from "connect/service";
// An account's list of calendars: which it has, shows, and in what colour, its default reminders
// and what Google emails about it.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  addListEntry,
  getListEntry,
  removeListEntry,
  updateListEntry,
} from "./calendar-contracts.ts";
import { PRIMARY } from "./events.ts";
import { CalendarEntry, entryOf } from "./google-resources.ts";
import { V3 } from "./google.ts";
import type { At } from "./google.ts";
import { service } from "./service.ts";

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

export const getListEntryLive = implement(getListEntry, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      ...entryAt(input.calendar_id ?? PRIMARY),
    })
    .pipe(service.as(CalendarEntry), Effect.map(entryOf))
);

export const addListEntryLive = implement(addListEntry, (input) =>
  logged("list-add").pipe(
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
  logged("list-update").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        body: lookOf(input),
        method: "PATCH",
        ...entryAt(input.calendar_id),
        query: { colorRgbFormat: rgb(input) },
      })
    ),
    service.as(CalendarEntry),
    Effect.map(entryOf)
  )
);

export const removeListEntryLive = implement(removeListEntry, (input) =>
  logged("list-remove").pipe(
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
