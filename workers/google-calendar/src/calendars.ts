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
import type { CalendarInfo, WorkingHours } from "./calendar-shapes.ts";
import { PRIMARY } from "./events.ts";
import { CalendarEntry, entryOf, GoogleCalendar } from "./google-resources.ts";
import { V3 } from "./google.ts";
import { service } from "./service.ts";

const calendarPath = (id: string) =>
  `${V3}/calendars/${encodeURIComponent(id)}`;
const entryPath = (id: string) =>
  `${V3}/users/me/calendarList/${encodeURIComponent(id)}`;

const DAYS = new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);
type Day = (typeof WorkingHours.Type)["times"][number]["day"];
const isDay = (day: string): day is Day => DAYS.has(day);

const hoursOf = (hours: (typeof GoogleCalendar.Type)["workingHours"]) =>
  hours === undefined
    ? null
    : {
        enabled: hours.workingHoursEnabled ?? false,
        times: (hours.availableTimes ?? []).flatMap((each) => {
          const day = each.dayOfWeek.toLowerCase();
          return isDay(day)
            ? [
                {
                  day,
                  end_minute: each.periodEnd,
                  start_minute: each.periodStart,
                },
              ]
            : [];
        }),
      };

// The addresses Google's calendar settings show, made from the id as Google makes them.
const PUBLIC = "https://calendar.google.com/calendar";

const infoOf = (calendar: typeof GoogleCalendar.Type): CalendarInfo => ({
  data_owner: calendar.dataOwner ?? null,
  description: calendar.description ?? null,
  embed_url: `${PUBLIC}/embed?src=${encodeURIComponent(calendar.id)}`,
  event_labels: (calendar.labelProperties?.eventLabels ?? []).map((each) => ({
    color: each.backgroundColor,
    id: each.id,
    name: each.name ?? null,
  })),
  id: calendar.id,
  location: calendar.location ?? null,
  public_ical_url: `${PUBLIC}/ical/${encodeURIComponent(calendar.id)}/public/basic.ics`,
  summary: calendar.summary ?? calendar.id,
  time_zone: calendar.timeZone ?? null,
  working_hours: hoursOf(calendar.workingHours),
});

interface About {
  readonly summary?: string;
  readonly description?: string;
  readonly location?: string;
  readonly time_zone?: string;
  readonly working_hours?: typeof WorkingHours.Type;
  readonly event_labels?: readonly {
    readonly id?: string;
    readonly name?: string;
    readonly color: string;
  }[];
}

const aboutOf = (input: About) =>
  given({
    description: input.description,
    labelProperties:
      input.event_labels === undefined
        ? undefined
        : {
            eventLabels: input.event_labels.map((each) =>
              given({
                backgroundColor: each.color,
                id: each.id,
                name: each.name,
              })
            ),
          },
    location: input.location,
    summary: input.summary,
    timeZone: input.time_zone,
    // Google takes working hours whole.
    workingHours:
      input.working_hours === undefined
        ? undefined
        : {
            availableTimes: input.working_hours.times.map((each) => ({
              dayOfWeek: each.day.toUpperCase(),
              periodEnd: each.end_minute,
              periodStart: each.start_minute,
            })),
            workingHoursEnabled: input.working_hours.enabled,
          },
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
