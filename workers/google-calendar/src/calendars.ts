// Calendars themselves, and an account's list of them.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { given } from "signalbox-connect/service";

import {
  addListEntry,
  clearCalendar,
  createCalendar,
  deleteCalendar,
  getCalendar,
  getListEntry,
  removeListEntry,
  transferCalendar,
  updateCalendar,
  updateListEntry,
} from "./calendar-contracts.ts";
import { PRIMARY } from "./events.ts";
import { GoogleCalendar } from "./google-resources.ts";
import { CalendarEntry, entryOf, V3 } from "./google.ts";
import { service } from "./service.ts";

const calendarPath = (id: string) =>
  `${V3}/calendars/${encodeURIComponent(id)}`;
const entryPath = (id: string) =>
  `${V3}/users/me/calendarList/${encodeURIComponent(id)}`;

const infoOf = (calendar: typeof GoogleCalendar.Type) => ({
  data_owner: calendar.dataOwner ?? null,
  description: calendar.description ?? null,
  id: calendar.id,
  location: calendar.location ?? null,
  summary: calendar.summary ?? calendar.id,
  time_zone: calendar.timeZone ?? null,
});

const aboutOf = (input: {
  summary?: string;
  description?: string;
  location?: string;
  time_zone?: string;
}) =>
  given({
    description: input.description,
    location: input.location,
    summary: input.summary,
    timeZone: input.time_zone,
  });

const logged = (what: string) =>
  Effect.gen(function* log() {
    (yield* EvlogLogger).set({ calendar_op: what });
  });

export const getCalendarLive = implement(getCalendar, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      path: calendarPath(input.calendar_id ?? PRIMARY),
    })
    .pipe(service.as(GoogleCalendar), Effect.map(infoOf))
);

export const createCalendarLive = implement(createCalendar, (input) =>
  logged("create").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        body: aboutOf(input),
        method: "POST",
        path: `${V3}/calendars`,
      })
    ),
    service.as(GoogleCalendar),
    Effect.map(infoOf)
  )
);

export const updateCalendarLive = implement(updateCalendar, (input) =>
  logged("update").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        body: aboutOf(input),
        method: "PATCH",
        path: calendarPath(input.calendar_id),
      })
    ),
    service.as(GoogleCalendar),
    Effect.map(infoOf)
  )
);

export const deleteCalendarLive = implement(deleteCalendar, (input) =>
  logged("delete").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        method: "DELETE",
        path: calendarPath(input.calendar_id),
      })
    ),
    Effect.as({ calendar_id: input.calendar_id })
  )
);

export const clearCalendarLive = implement(clearCalendar, (input) =>
  logged("clear").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        method: "POST",
        path: `${calendarPath(PRIMARY)}/clear`,
      })
    ),
    Effect.as({ calendar_id: PRIMARY })
  )
);

export const transferCalendarLive = implement(transferCalendar, (input) =>
  logged("transfer").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        method: "POST",
        path: `${calendarPath(input.calendar_id)}/transferOwnership`,
        // Google takes this only from a Workspace administrator, and only with useAdminAccess.
        query: { newDataOwner: input.new_owner, useAdminAccess: true },
      })
    ),
    Effect.as({ calendar_id: input.calendar_id, new_owner: input.new_owner })
  )
);

const lookOf = (input: {
  color?: string;
  hidden?: boolean;
  selected?: boolean;
  summary_override?: string;
  text_color?: string;
}) =>
  given({
    backgroundColor: input.color,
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
      path: entryPath(input.calendar_id ?? PRIMARY),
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
        path: entryPath(input.calendar_id),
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
        path: entryPath(input.calendar_id),
      })
    ),
    Effect.as({ calendar_id: input.calendar_id })
  )
);
