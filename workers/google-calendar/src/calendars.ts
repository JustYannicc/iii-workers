import { given } from "connect/service";
// Calendars themselves: read, made, changed, deleted, cleared and given away, with their working
// hours, event labels and public addresses.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { heldTo, leftTo } from "./asks.ts";
import {
  clearCalendar,
  createCalendar,
  deleteCalendar,
  describeClearCalendar,
  describeDeleteCalendar,
  describeTransferCalendar,
  describeUpdateCalendarAny,
  getCalendar,
  transferCalendar,
  updateAnyCalendar,
  updateCalendar,
} from "./calendar-contracts.ts";
import {
  clearLine,
  deleteCalendarLine,
  transferLine,
  updateCalendarLine,
} from "./calendar-lines.ts";
import type { CalendarInfo, WorkingHours } from "./calendar-shapes.ts";
import { GoogleCalendar } from "./google-resources.ts";
import { PRIMARY, under, V3 } from "./google.ts";
import { service } from "./service.ts";
import {
  calendarAt,
  isCalled,
  isPublicAs,
  notPublic,
  readCalendar,
} from "./sharing.ts";
import { when } from "./when.ts";
import { lineFor } from "./words.ts";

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
  readCalendar(input.account, input.calendar_id ?? PRIMARY).pipe(
    Effect.map(infoOf)
  )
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

type Now = typeof GoogleCalendar.Type;

const labelsOf = (calendar: Now) => calendar.labelProperties?.eventLabels ?? [];

/** The names of the labels a change leaves out, a label's colour when it has none. */
const labelsGone = (calendar: Now, { event_labels }: About) => {
  if (event_labels === undefined) {
    return [];
  }
  const kept = new Set(event_labels.map(({ id }) => id));
  return labelsOf(calendar).flatMap(({ backgroundColor, id, name }) =>
    kept.has(id) ? [] : [name ?? backgroundColor]
  );
};

/** What the change replaces of the calendar; nothing for a field it does not give. */
const replaced = (calendar: Now, input: About) =>
  given({
    description: when(
      input.description !== undefined,
      calendar.description ?? ""
    ),
    event_labels: when(
      input.event_labels !== undefined,
      labelsOf(calendar).map(({ backgroundColor, id, name }) =>
        given({ color: backgroundColor, id, name })
      )
    ),
    location: when(input.location !== undefined, calendar.location ?? ""),
    summary: when(input.summary !== undefined, calendar.summary ?? ""),
    time_zone: when(input.time_zone !== undefined, calendar.timeZone),
  });

const patch = (
  account: string | undefined,
  calendar_id: string,
  about: About
) =>
  service
    .send({
      account,
      body: aboutOf(about),
      method: "PATCH",
      ...calendarAt(calendar_id),
    })
    .pipe(service.as(GoogleCalendar), Effect.map(infoOf));

export const updateCalendarLive = implement(updateCalendar, (input) =>
  Effect.gen(function* update() {
    yield* logged("update");
    const { account, calendar_id } = input;
    yield* leftTo(
      updateAnyCalendar,
      "working_hours",
      input.working_hours !== undefined
    );
    const now = yield* readCalendar(account, calendar_id);
    yield* leftTo(
      updateAnyCalendar,
      "labels",
      labelsGone(now, input).length > 0
    );
    yield* notPublic(account, calendar_id, updateAnyCalendar);
    const changed = yield* patch(account, calendar_id, input);
    const before = replaced(now, input);
    return Object.keys(before).length === 0 ? changed : { ...changed, before };
  })
);

const sorted = (names: readonly string[]) => JSON.stringify(names.toSorted());

export const updateAnyCalendarLive = implement(updateAnyCalendar, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateAnyCalendar);
    yield* logged("update-any");
    const { account, calendar_id, labels_gone } = input;
    const now = yield* isCalled(account, calendar_id, input.calendar_name);
    yield* isPublicAs(account, calendar_id, input.public_calendar);
    yield* heldTo(
      "calendar",
      "other_labels",
      sorted(labelsGone(now, input)) === sorted(labels_gone)
    );
    return yield* patch(account, calendar_id, input);
  })
);

export const deleteCalendarLive = implement(deleteCalendar, (input) =>
  Effect.gen(function* deleting() {
    yield* requirePersonApproval(deleteCalendar);
    yield* logged("delete");
    const { account, calendar_id } = input;
    yield* isCalled(account, calendar_id, input.calendar_name);
    yield* service.send({
      account,
      method: "DELETE",
      ...calendarAt(calendar_id),
    });
    return { calendar_id };
  })
);

export const clearCalendarLive = implement(clearCalendar, (input) =>
  Effect.gen(function* clearing() {
    yield* requirePersonApproval(clearCalendar);
    yield* logged("clear");
    yield* isCalled(input.account, PRIMARY, input.calendar_name);
    yield* service.send({
      account: input.account,
      method: "POST",
      ...under(calendarAt(PRIMARY), "clear"),
    });
    return { calendar_id: PRIMARY };
  })
);

export const transferCalendarLive = implement(transferCalendar, (input) =>
  Effect.gen(function* transferring() {
    yield* requirePersonApproval(transferCalendar);
    yield* logged("transfer");
    const { account, calendar_id, calendar_name, new_owner, owner_now } = input;
    const now = yield* isCalled(account, calendar_id, calendar_name);
    yield* heldTo(
      "calendar",
      "other_owner",
      now.dataOwner?.toLowerCase() === owner_now.toLowerCase()
    );
    yield* service.send({
      account,
      method: "POST",
      ...under(calendarAt(calendar_id), "transferOwnership"),
      // Google takes this only from a Workspace administrator, and only with useAdminAccess.
      query: { newDataOwner: new_owner, useAdminAccess: true },
    });
    return { calendar_id, new_owner };
  })
);

export const describeUpdateCalendarAnyLive = implementDescription(
  describeUpdateCalendarAny,
  (input: typeof updateAnyCalendar.input.Type) =>
    lineFor(updateCalendarLine(input))
);
export const describeDeleteCalendarLive = implementDescription(
  describeDeleteCalendar,
  (input: typeof deleteCalendar.input.Type) =>
    lineFor(deleteCalendarLine(input))
);
export const describeClearCalendarLive = implementDescription(
  describeClearCalendar,
  (input: typeof clearCalendar.input.Type) => lineFor(clearLine(input))
);
export const describeTransferCalendarLive = implementDescription(
  describeTransferCalendar,
  (input: typeof transferCalendar.input.Type) => lineFor(transferLine(input))
);
