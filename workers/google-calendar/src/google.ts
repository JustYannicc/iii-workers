/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What Google Calendar answers, the parts this worker reads, and how they become the functions'
// shapes. Everything else in an answer is dropped.
import type { ServiceCall } from "connect/service";
import { Effect, Schema, SchemaGetter } from "effect";
import { decodeUnknownEffect } from "effect/SchemaParser";

import { linksIn } from "./event-links.ts";
import { fingerprintOf } from "./fingerprint.ts";
import { Response } from "./shapes.ts";
import type { Event, When } from "./shapes.ts";

export { PRIMARY } from "./whose.ts";

/** Under the service's base_url. */
export const V3 = "/calendar/v3";

/** Where a request goes: a path template, and the values connect fills it in with. */
export type At = Pick<ServiceCall, "params" | "path">;

/** A calendar's events, or one of them. */
export const eventsAt = (calendarId: string, eventId?: string): At => ({
  params: { calendarId, eventId },
  path: `${V3}/calendars/{calendarId}/events${eventId === undefined ? "" : "/{eventId}"}`,
});

/** What a request below `at` names: one of Calendar's methods on it. */
type Method =
  | "clear"
  | "import"
  | "instances"
  | "move"
  | "quickAdd"
  | "transferOwnership";

/** A method of what `at` names, such as an event's move. */
export const under = (at: At, method: Method): At => ({
  params: at.params,
  path: `${at.path}/${method}`,
});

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

/** Whether an event of its kind declines invitations at its time. */
const Declining = Schema.Struct({
  autoDeclineMode: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/events#resource
const EventFields = Schema.Struct({
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        fileUrl: Schema.String,
        mimeType: Schema.optionalKey(Schema.String),
        title: Schema.optionalKey(Schema.String),
      })
    )
  ),
  attendees: Schema.optionalKey(Schema.Array(GoogleAttendee)),
  attendeesOmitted: Schema.optionalKey(Schema.Boolean),
  birthdayProperties: Schema.optionalKey(
    Schema.Struct({
      contact: Schema.optionalKey(Schema.String),
      type: Schema.optionalKey(Schema.String),
    })
  ),
  conferenceData: Schema.optionalKey(
    Schema.Struct({
      entryPoints: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ entryPointType: Schema.String, uri: Schema.String })
        )
      ),
    })
  ),
  colorId: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  // A deleted event is only guaranteed its id (and status cancelled).
  end: Schema.optionalKey(GoogleTime),
  // How the event may be changed by its guests, its reminders, and, for a changed occurrence,
  // when it was first meant to be.
  guestsCanInviteOthers: Schema.optionalKey(Schema.Boolean),
  guestsCanModify: Schema.optionalKey(Schema.Boolean),
  guestsCanSeeOtherGuests: Schema.optionalKey(Schema.Boolean),
  originalStartTime: Schema.optionalKey(GoogleTime),
  reminders: Schema.optionalKey(
    Schema.Struct({
      overrides: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ method: Schema.String, minutes: Schema.Int })
        )
      ),
      useDefault: Schema.optionalKey(Schema.Boolean),
    })
  ),
  // Google's own version, another after every change of it, a guest's answer too.
  etag: Schema.optionalKey(Schema.String),
  eventLabelId: Schema.optionalKey(Schema.String),
  eventType: Schema.optionalKey(Schema.String),
  focusTimeProperties: Schema.optionalKey(Declining),
  hangoutLink: Schema.optionalKey(Schema.String),
  htmlLink: Schema.optionalKey(Schema.String),
  iCalUID: Schema.optionalKey(Schema.String),
  id: Schema.String,
  location: Schema.optionalKey(Schema.String),
  organizer: Schema.optionalKey(
    Schema.Struct({
      email: Schema.optionalKey(Schema.String),
      self: Schema.optionalKey(Schema.Boolean),
    })
  ),
  outOfOfficeProperties: Schema.optionalKey(Declining),
  recurrence: Schema.optionalKey(Schema.Array(Schema.String)),
  recurringEventId: Schema.optionalKey(Schema.String),
  start: Schema.optionalKey(GoogleTime),
  status: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  transparency: Schema.optionalKey(Schema.String),
  visibility: Schema.optionalKey(Schema.String),
});

/** An event, with the version the worker tells from all of Google's answer, unread fields too. */
export const GoogleEvent = Schema.Record(Schema.String, Schema.Json).pipe(
  Schema.decodeTo(
    Schema.toType(
      Schema.Struct({ ...EventFields.fields, fingerprint: Schema.String })
    ),
    {
      decode: SchemaGetter.transformEffect((raw) =>
        decodeUnknownEffect(EventFields)(raw).pipe(
          Effect.map((event) => ({ ...event, fingerprint: fingerprintOf(raw) }))
        )
      ),
      encode: SchemaGetter.forbidden(() => "An event is only read."),
    }
  )
);
export type GoogleEvent = typeof GoogleEvent.Type;

// https://developers.google.com/workspace/calendar/api/v3/reference/events/list#response
export const EventList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(GoogleEvent)),
  nextPageToken: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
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
export const responseOf = (value: string | undefined) =>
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

const attachmentsOf = (event: GoogleEvent) =>
  (event.attachments ?? []).map((each) => ({
    file_url: each.fileUrl,
    mime_type: each.mimeType ?? null,
    title: each.title ?? null,
  }));

/** Where the links lead in what the event says, as a call hands it on. */
export const linksNow = ({
  attachments = [],
  description,
  location,
}: GoogleEvent) =>
  linksIn({
    attachments: attachments.map(({ fileUrl, title }) => ({
      file_url: fileUrl,
      ...(title !== undefined && { title }),
    })),
    description,
    location,
  });

const attendeesOf = (event: GoogleEvent) =>
  (event.attendees ?? []).map((each) => ({
    email: each.email ?? null,
    name: each.displayName ?? null,
    optional: each.optional ?? false,
    organizer: each.organizer ?? false,
    response: responseOf(each.responseStatus),
    self: each.self ?? false,
  }));

// A label Google removed reads as an empty string.
const labelOf = (event: GoogleEvent) =>
  event.eventLabelId === undefined || event.eventLabelId === ""
    ? null
    : event.eventLabelId;

const meetOf = (event: GoogleEvent) =>
  event.hangoutLink ??
  event.conferenceData?.entryPoints?.find(
    (each) => each.entryPointType === "video"
  )?.uri ??
  null;

const DECLINES: ReadonlyMap<string, "all" | "new"> = new Map([
  ["declineAllConflictingInvitations", "all"],
  ["declineOnlyNewConflictingInvitations", "new"],
]);

const isStatus = Schema.is(Schema.Literals(["outOfOffice", "workingLocation"]));

/** What the event tells others about the person, which is made, changed and deleted by asking. */
export const statusOf = ({ eventType }: GoogleEvent) =>
  isStatus(eventType) ? eventType : null;

/** The kinds of event that can decline invitations. */
const CAN_DECLINE = new Set(["focusTime", "outOfOffice"]);

/**
 * Which invitations at its time the event declines. A mode Google adds later reads as all, and so
 * does an event that can decline and does not say: Google does not document leaving that out.
 */
export const declinesOf = (event: GoogleEvent) => {
  const mode =
    event.outOfOfficeProperties?.autoDeclineMode ??
    event.focusTimeProperties?.autoDeclineMode ??
    (CAN_DECLINE.has(event.eventType ?? "default") ? "unsaid" : "declineNone");
  return mode === "declineNone" ? "none" : (DECLINES.get(mode) ?? "all");
};

/** Google's event as the functions answer it. */
/**
 * What its guests may do, as it is set. Google documents what holds for one it leaves out: they may
 * invite others and see each other, and may not change it.
 */
export const rightsOf = (event: GoogleEvent) => ({
  guests_can_invite_others: event.guestsCanInviteOthers ?? true,
  guests_can_modify: event.guestsCanModify ?? false,
  guests_can_see_other_guests: event.guestsCanSeeOtherGuests ?? true,
});

export const toEvent = (calendarId: string, event: GoogleEvent): Event => ({
  attachments: attachmentsOf(event),
  attendees: attendeesOf(event),
  attendees_omitted: event.attendeesOmitted ?? false,
  auto_decline: declinesOf(event),
  busy: event.transparency !== "transparent",
  calendar_id: calendarId,
  color_id: event.colorId ?? null,
  description: event.description ?? null,
  event_type: event.eventType ?? "default",
  ...rightsOf(event),
  html_link: event.htmlLink ?? null,
  ical_uid: event.iCalUID ?? null,
  id: event.id,
  label_id: labelOf(event),
  location: event.location ?? null,
  meet_link: meetOf(event),
  my_response: responseOf(selfOf(event)?.responseStatus),
  organizer: event.organizer?.email ?? null,
  organizer_self: event.organizer?.self ?? false,
  recurrence: event.recurrence ?? [],
  recurring_event_id: event.recurringEventId ?? null,
  status: event.status ?? "confirmed",
  summary: event.summary ?? null,
  version: event.fingerprint,
  visibility: event.visibility ?? "default",
  when: whenOf(event),
});
