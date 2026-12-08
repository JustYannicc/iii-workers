/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What Google Calendar answers, the parts this worker reads, and how they become the functions'
// shapes. Everything else in an answer is dropped.
import { Schema } from "effect";

import { Response } from "./shapes.ts";
import type { Event, ListEntry, When } from "./shapes.ts";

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
  // A deleted event is only guaranteed its id (and status cancelled).
  end: Schema.optionalKey(GoogleTime),
  hangoutLink: Schema.optionalKey(Schema.String),
  htmlLink: Schema.optionalKey(Schema.String),
  iCalUID: Schema.optionalKey(Schema.String),
  id: Schema.String,
  location: Schema.optionalKey(Schema.String),
  organizer: Schema.optionalKey(
    Schema.Struct({ self: Schema.optionalKey(Schema.Boolean) })
  ),
  recurrence: Schema.optionalKey(Schema.Array(Schema.String)),
  recurringEventId: Schema.optionalKey(Schema.String),
  start: Schema.optionalKey(GoogleTime),
  status: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  transparency: Schema.optionalKey(Schema.String),
});
export type GoogleEvent = typeof GoogleEvent.Type;

// https://developers.google.com/workspace/calendar/api/v3/reference/events/list#response
export const EventList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(GoogleEvent)),
  nextPageToken: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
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

/** A calendar list entry as the functions answer it. */
export const entryOf = (entry: CalendarEntry): ListEntry => ({
  access_role: entry.accessRole,
  color: entry.backgroundColor ?? null,
  hidden: entry.hidden ?? false,
  id: entry.id,
  primary: entry.primary ?? false,
  selected: entry.selected ?? false,
  summary: entry.summaryOverride ?? entry.summary ?? entry.id,
  time_zone: entry.timeZone ?? null,
});

// An answer Google adds later reads as no answer rather than failing the whole event.
const isResponse = Schema.is(Response);
const responseOf = (value: string | undefined) =>
  isResponse(value) ? value : null;

const whenOf = ({ end, start }: GoogleEvent): When | null => {
  if (start?.date !== undefined) {
    return {
      all_day: true,
      end_date: end?.date ?? start.date,
      start_date: start.date,
    };
  }
  return start?.dateTime === undefined
    ? null
    : {
        all_day: false,
        end: end?.dateTime ?? start.dateTime,
        start: start.dateTime,
        time_zone: start.timeZone ?? null,
      };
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
  ical_uid: event.iCalUID ?? null,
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
  recurrence: event.recurrence ?? [],
  recurring_event_id: event.recurringEventId ?? null,
  status: event.status ?? "confirmed",
  summary: event.summary ?? null,
  when: whenOf(event),
});

const zoneParts = (zone: string, at: number) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
    minute: "numeric",
    month: "numeric",
    second: "numeric",
    timeZone: zone,
    year: "numeric",
  }).formatToParts(new Date(at));
  const part = (type: string) =>
    Number(parts.find((each) => each.type === type)?.value ?? 0);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second")
  );
};

/** Midnight at the start of `date` in `zone`, as a moment; UTC's when the zone is unknown. */
export const midnight = (date: string, zone: string | undefined) => {
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (zone === undefined) {
    return utc;
  }
  try {
    // The zone's offset near that midnight, then once more at the guess, for a day that changes it.
    const guess = utc - (zoneParts(zone, utc) - utc);
    return utc - (zoneParts(zone, guess) - guess);
  } catch {
    // A zone Intl does not know.
    return utc;
  }
};

/** When an event starts, as a moment: all-day ones at midnight in `zone`, deleted ones last. */
export const startsAt = (when: When | null, zone: string | undefined) => {
  if (when === null) {
    return Number.POSITIVE_INFINITY;
  }
  return when.all_day
    ? midnight(when.start_date, zone)
    : Date.parse(when.start);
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
