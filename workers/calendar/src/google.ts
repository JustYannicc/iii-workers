/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What Google Calendar answers, the parts this worker reads, and how they become the functions'
// shapes. Everything else in an answer is dropped.
import { Schema } from "effect";

import { Response } from "./contracts.ts";
import type { AgendaEvent, Event, When } from "./contracts.ts";

/** Under the service's base_url. */
export const V3 = "/calendar/v3";

/** The path of a calendar's events, or of one of them, every id encoded. */
export const eventsPath = (calendarId: string, eventId?: string) =>
  `${V3}/calendars/${encodeURIComponent(calendarId)}/events${
    eventId === undefined ? "" : `/${encodeURIComponent(eventId)}`
  }`;

// https://developers.google.com/workspace/calendar/api/v3/reference/events#resource
const GoogleTime = Schema.Struct({
  date: Schema.optionalKey(Schema.String),
  dateTime: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});

export const GoogleAttendee = Schema.Struct({
  additionalGuests: Schema.optionalKey(Schema.Int),
  comment: Schema.optionalKey(Schema.String),
  displayName: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
  optional: Schema.optionalKey(Schema.Boolean),
  organizer: Schema.optionalKey(Schema.Boolean),
  responseStatus: Schema.optionalKey(Schema.String),
  self: Schema.optionalKey(Schema.Boolean),
});
export type GoogleAttendee = typeof GoogleAttendee.Type;

// https://developers.google.com/workspace/calendar/api/v3/reference/events#resource
export const GoogleEvent = Schema.Struct({
  attendees: Schema.optionalKey(Schema.Array(GoogleAttendee)),
  conferenceData: Schema.optionalKey(
    Schema.Struct({
      entryPoints: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ entryPointType: Schema.String, uri: Schema.String })
        )
      ),
    })
  ),
  description: Schema.optionalKey(Schema.String),
  end: GoogleTime,
  hangoutLink: Schema.optionalKey(Schema.String),
  htmlLink: Schema.optionalKey(Schema.String),
  id: Schema.String,
  location: Schema.optionalKey(Schema.String),
  organizer: Schema.optionalKey(
    Schema.Struct({ self: Schema.optionalKey(Schema.Boolean) })
  ),
  recurringEventId: Schema.optionalKey(Schema.String),
  start: GoogleTime,
  status: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  transparency: Schema.optionalKey(Schema.String),
});
export type GoogleEvent = typeof GoogleEvent.Type;

// https://developers.google.com/workspace/calendar/api/v3/reference/events/list#response
export const EventList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(GoogleEvent)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/calendarList#resource
export const CalendarEntry = Schema.Struct({
  accessRole: Schema.String,
  backgroundColor: Schema.optionalKey(Schema.String),
  hidden: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  primary: Schema.optionalKey(Schema.Boolean),
  selected: Schema.optionalKey(Schema.Boolean),
  summary: Schema.optionalKey(Schema.String),
  summaryOverride: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});
export type CalendarEntry = typeof CalendarEntry.Type;

// https://developers.google.com/workspace/calendar/api/v3/reference/calendarList/list#response
export const CalendarList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(CalendarEntry)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query#response
export const FreeBusyAnswer = Schema.Struct({
  calendars: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        busy: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ end: Schema.String, start: Schema.String })
          )
        ),
        errors: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({ domain: Schema.String, reason: Schema.String })
          )
        ),
      })
    )
  ),
});

// An answer Google adds later reads as no answer rather than failing the whole event.
const isResponse = Schema.is(Response);
const responseOf = (value: string | undefined) =>
  isResponse(value) ? value : null;

const whenOf = (event: GoogleEvent): When =>
  event.start.date === undefined
    ? {
        all_day: false,
        end: event.end.dateTime ?? "",
        start: event.start.dateTime ?? "",
        time_zone: event.start.timeZone ?? null,
      }
    : {
        all_day: true,
        end_date: event.end.date ?? event.start.date,
        start_date: event.start.date,
      };

/** The account's own entry on the guest list, if it is a guest. */
export const selfOf = (event: GoogleEvent) =>
  event.attendees?.find((each) => each.self === true);

/** Google's event as the functions answer it. */
export const shaped = (calendarId: string, event: GoogleEvent): Event => ({
  attendees: (event.attendees ?? []).map((each) => ({
    email: each.email ?? null,
    name: each.displayName ?? null,
    optional: each.optional ?? false,
    organizer: each.organizer ?? false,
    response: responseOf(each.responseStatus),
    self: each.self ?? false,
  })),
  busy: event.transparency !== "transparent",
  calendar_id: calendarId,
  description: event.description ?? null,
  html_link: event.htmlLink ?? null,
  id: event.id,
  location: event.location ?? null,
  meet_link:
    event.hangoutLink ??
    event.conferenceData?.entryPoints?.find(
      (each) => each.entryPointType === "video"
    )?.uri ??
    null,
  my_response: responseOf(selfOf(event)?.responseStatus),
  organizer_self: event.organizer?.self ?? false,
  recurring_event_id: event.recurringEventId ?? null,
  status: event.status ?? "confirmed",
  summary: event.summary ?? null,
  when: whenOf(event),
});

// By day (the day as the time is written), all-day events first on their day, then by the moment.
const sortKey = (event: AgendaEvent): [string, number, number] =>
  event.when.all_day
    ? [event.when.start_date, 0, 0]
    : [event.when.start.slice(0, 10), 1, Date.parse(event.when.start)];

export const byStart = (a: AgendaEvent, b: AgendaEvent) => {
  const [dayA, kindA, atA] = sortKey(a);
  const [dayB, kindB, atB] = sortKey(b);
  return dayA.localeCompare(dayB) || kindA - kindB || atA - atB;
};

const DAY = 86_400_000;

/** A time as Google wants it: seconds written out. */
export const withSeconds = (time: string) =>
  /T\d{2}:\d{2}(?:Z|[+-]|$)/u.test(time)
    ? time.replace(/(?<minutes>T\d{2}:\d{2})/u, "$<minutes>:00")
    : time;

/** `from` and `to` from the caller's range, now and the default days filling the gaps. */
export const rangeOf = (
  input: { from?: string; to?: string; days?: number },
  now: number,
  defaultDays: number
): { from: string; to: string } | string => {
  const from =
    input.from === undefined
      ? new Date(now).toISOString()
      : withSeconds(input.from);
  const to =
    input.to === undefined
      ? new Date(
          Date.parse(from) + (input.days ?? defaultDays) * DAY
        ).toISOString()
      : withSeconds(input.to);
  return Date.parse(to) > Date.parse(from)
    ? { from, to }
    : `to (${to}) is not after from (${from})`;
};

/** Busy intervals of any offsets as one sorted list in UTC, overlapping and touching ones merged. */
export const merged = (
  intervals: readonly { readonly start: string; readonly end: string }[]
) => {
  const spans = intervals
    .map((each) => [Date.parse(each.start), Date.parse(each.end)] as const)
    .filter(([start, end]) => Number.isFinite(start) && end > start)
    .toSorted((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [start, end] of spans) {
    const last = out.at(-1);
    if (last !== undefined && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      out.push([start, end]);
    }
  }
  return out.map(([start, end]) => ({
    end: new Date(end).toISOString(),
    start: new Date(start).toISOString(),
  }));
};
