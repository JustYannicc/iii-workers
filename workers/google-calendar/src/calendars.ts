import { given } from "connect/service";
// Calendars themselves: read, made, changed, deleted, cleared and given away, with their working
// hours, event labels and public addresses.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  clearCalendar,
  createCalendar,
  deleteCalendar,
  getCalendar,
  transferCalendar,
  updateCalendar,
} from "./calendar-contracts.ts";
import type { CalendarInfo, WorkingHours } from "./calendar-shapes.ts";
import { PRIMARY } from "./events.ts";
import { GoogleCalendar } from "./google-resources.ts";
import { under, V3 } from "./google.ts";
import type { At } from "./google.ts";
import { service } from "./service.ts";

const calendarAt = (id: string): At => ({
  params: { id },
  path: `${V3}/calendars/{id}`,
});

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
              dayOfWeek: each.day,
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
      ...calendarAt(input.calendar_id ?? PRIMARY),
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
        ...calendarAt(input.calendar_id),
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
        ...calendarAt(input.calendar_id),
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
        ...under(calendarAt(PRIMARY), "clear"),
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
        ...under(calendarAt(input.calendar_id), "transferOwnership"),
        // Google takes this only from a Workspace administrator, and only with useAdminAccess.
        query: { newDataOwner: input.new_owner, useAdminAccess: true },
      })
    ),
    Effect.as({ calendar_id: input.calendar_id, new_owner: input.new_owner })
  )
);
