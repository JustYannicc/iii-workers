// The fake's events: list, read, create, change, delete, occurrences, move, import, quick add, and
// busy times, in the shapes Google documents
// (https://developers.google.com/workspace/calendar/api/v3/reference/events).
import { Schema } from "effect";
import type { Answer } from "signalbox-connect/testing";

import {
  calendarOf,
  empty,
  endOf,
  event,
  notFound,
  occurrences,
  ok,
  startOf,
} from "./fake-state.ts";
import type { Asked, Calendar, FakeEvent } from "./fake-state.ts";

const Time = Schema.Struct({
  date: Schema.optionalKey(Schema.String),
  dateTime: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});
const TimePatch = Schema.Struct({
  date: Schema.optionalKey(Schema.NullOr(Schema.String)),
  dateTime: Schema.optionalKey(Schema.NullOr(Schema.String)),
  timeZone: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const FreeBusyRequest = Schema.Struct({
  items: Schema.Array(Schema.Struct({ id: Schema.String })),
  timeMax: Schema.String,
  timeMin: Schema.String,
});
const NewEvent = Schema.Struct({
  attendees: Schema.optionalKey(
    Schema.Array(Schema.Struct({ email: Schema.String }))
  ),
  conferenceData: Schema.optionalKey(Schema.Unknown),
  description: Schema.optionalKey(Schema.String),
  end: Time,
  iCalUID: Schema.optionalKey(Schema.String),
  id: Schema.optionalKey(Schema.String),
  location: Schema.optionalKey(Schema.String),
  recurrence: Schema.optionalKey(Schema.Array(Schema.String)),
  start: Time,
  summary: Schema.optionalKey(Schema.String),
});
const Patch = Schema.Struct({
  attendees: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        comment: Schema.optionalKey(Schema.String),
        email: Schema.String,
        responseStatus: Schema.optionalKey(Schema.String),
      })
    )
  ),
  attendeesOmitted: Schema.optionalKey(Schema.Boolean),
  description: Schema.optionalKey(Schema.String),
  end: Schema.optionalKey(TimePatch),
  location: Schema.optionalKey(Schema.String),
  recurrence: Schema.optionalKey(Schema.Array(Schema.String)),
  start: Schema.optionalKey(TimePatch),
  summary: Schema.optionalKey(Schema.String),
  transparency: Schema.optionalKey(Schema.String),
});

// What an event carries beyond its time, kept as Google keeps it.
const EXTRAS = [
  "colorId",
  "eventLabelId",
  "visibility",
  "transparency",
  "eventType",
  "outOfOfficeProperties",
  "focusTimeProperties",
  "workingLocationProperties",
  "attachments",
  "guestsCanModify",
  "guestsCanInviteOthers",
  "guestsCanSeeOtherGuests",
] as const;
const Fields = Schema.Record(Schema.String, Schema.Unknown);
const extrasOf = (body: unknown) => {
  const fields = Schema.decodeUnknownSync(Fields)(body ?? {});
  return Object.fromEntries(
    EXTRAS.flatMap((key) => (key in fields ? [[key, fields[key]]] : []))
  );
};

const inWindow = (each: FakeEvent, query: Readonly<Record<string, string>>) => {
  const from = Date.parse(query.timeMin ?? "");
  const to = Date.parse(query.timeMax ?? "");
  return (
    (Number.isNaN(to) || startOf(each) < to) &&
    (Number.isNaN(from) || endOf(each) > from)
  );
};

const page = (calendar: Calendar, items: FakeEvent[]) =>
  ok({ items, kind: "calendar#events", timeZone: calendar.entry.timeZone });

const list = (calendar: Calendar, { query = {} }: Asked) => {
  const words = query.q?.toLowerCase();
  const all =
    query.singleEvents === "true"
      ? calendar.events.flatMap(occurrences)
      : calendar.events;
  return page(
    calendar,
    all
      .filter((each) => inWindow(each, query))
      .filter(
        (each) =>
          words === undefined || each.summary.toLowerCase().includes(words)
      )
      .filter(
        (each) => query.iCalUID === undefined || each.iCalUID === query.iCalUID
      )
      .filter(
        (each) =>
          query.eventTypes === undefined ||
          (each.eventType ?? "default") === query.eventTypes
      )
      .toSorted((a, b) => startOf(a) - startOf(b))
  );
};

const create = (calendar: Calendar, { body, query = {} }: Asked) => {
  const given = Schema.decodeUnknownSync(NewEvent)(body);
  const meet =
    given.conferenceData !== undefined && query.conferenceDataVersion === "1";
  const { attendees, conferenceData: _conference, recurrence, ...rest } = given;
  const made = event(
    calendar.entry.id,
    given.summary ?? "",
    { ...given.start },
    { ...given.end },
    {
      ...rest,
      ...(recurrence === undefined ? {} : { recurrence: [...recurrence] }),
      ...(attendees === undefined
        ? {}
        : {
            attendees: attendees.map((each) => ({
              email: each.email,
              responseStatus: "needsAction",
            })),
          }),
      ...(meet ? { hangoutLink: "https://meet.example.com/new-call" } : {}),
      ...extrasOf(body),
    }
  );
  if (calendar.events.some((each) => each.id === made.id)) {
    return {
      body: {
        error: {
          code: 409,
          message: "The requested identifier already exists.",
        },
      },
      status: 409,
    };
  }
  calendar.events.push(made);
  return ok(made);
};

const patch = (found: FakeEvent, { body, query = {} }: Asked) => {
  const { attendees, attendeesOmitted, recurrence, ...rest } =
    Schema.decodeUnknownSync(Patch)(body);
  // Google merges a patch's objects into what is there; a null takes a field away.
  for (const key of ["start", "end"] as const) {
    const given = rest[key];
    if (given !== undefined) {
      const merged = Object.fromEntries(
        Object.entries({ ...found[key], ...given }).filter(
          ([, value]) => value !== null
        )
      );
      if ("date" in merged && "dateTime" in merged) {
        return {
          body: { error: { code: 400, message: "Invalid start time." } },
          status: 400,
        };
      }
      found[key] = merged;
    }
  }
  const { end: _end, start: _start, ...plain } = rest;
  Object.assign(found, plain, extrasOf(body));
  if (recurrence !== undefined) {
    found.recurrence = [...recurrence];
  }
  if (attendees !== undefined && attendeesOmitted === true) {
    for (const given of attendees) {
      const guest = found.attendees?.find((each) => each.email === given.email);
      if (guest !== undefined) {
        Object.assign(guest, given);
      }
    }
  } else if (attendees !== undefined) {
    found.attendees = attendees.map((each) => ({
      responseStatus: "needsAction",
      ...each,
    }));
  }
  if (query.conferenceDataVersion === "1") {
    found.hangoutLink = "https://meet.example.com/added-call";
  }
  return ok(found);
};

const one = (
  calendar: Calendar,
  asked: Asked,
  id: string,
  action?: string
): Answer => {
  const found = calendar.events
    .flatMap((each) => [
      each,
      ...(each.recurrence === undefined ? [] : occurrences(each)),
    ])
    .find((each) => each.id === id);
  if (found === undefined) {
    return notFound;
  }
  if (action === "instances") {
    return page(
      calendar,
      occurrences(found).filter((each) => inWindow(each, asked.query ?? {}))
    );
  }
  if (action === "move") {
    const target = calendarOf(asked.account, asked.query?.destination ?? "");
    if (target === undefined) {
      return notFound;
    }
    calendar.events = calendar.events.filter((each) => each !== found);
    target.events.push(found);
    return ok(found);
  }
  if (asked.method === "DELETE") {
    calendar.events = calendar.events.filter((each) => each !== found);
    return empty;
  }
  return asked.method === "PATCH" ? patch(found, asked) : ok(found);
};

/** /calendar/v3/calendars/<id>/events[/<event>[/<action>]] */
export const events = (
  asked: Asked,
  calendarId: string,
  rest: readonly string[]
): Answer => {
  const calendar = calendarOf(asked.account, calendarId);
  if (calendar === undefined) {
    return notFound;
  }
  const [id, action] = rest;
  if (id === "import") {
    return create(calendar, asked);
  }
  if (id === "quickAdd") {
    const text = asked.query?.text ?? "";
    const made = event(
      calendar.entry.id,
      text,
      { dateTime: new Date(Date.now() + 86_400_000).toISOString() },
      {
        dateTime: new Date(Date.now() + 90_000_000).toISOString(),
      }
    );
    calendar.events.push(made);
    return ok(made);
  }
  if (id === undefined) {
    return asked.method === "POST"
      ? create(calendar, asked)
      : list(calendar, asked);
  }
  return one(calendar, asked, id, action);
};

export const freeBusy = ({ account, body }: Asked) => {
  const asked = Schema.decodeUnknownSync(FreeBusyRequest)(body);
  const [from, to] = [Date.parse(asked.timeMin), Date.parse(asked.timeMax)];
  const busyOf = (found: Calendar) =>
    found.events
      .flatMap(occurrences)
      .filter(
        (each) =>
          each.transparency !== "transparent" &&
          startOf(each) < to &&
          endOf(each) > from
      )
      .map((each) => ({
        end: new Date(endOf(each)).toISOString(),
        start: new Date(startOf(each)).toISOString(),
      }));
  const calendars = Object.fromEntries(
    asked.items.map(({ id }) => {
      const found = calendarOf(account, id);
      return [
        id,
        found === undefined
          ? { busy: [], errors: [{ domain: "global", reason: "notFound" }] }
          : { busy: busyOf(found) },
      ];
    })
  );
  return ok({
    calendars,
    kind: "calendar#freeBusy",
    timeMax: asked.timeMax,
    timeMin: asked.timeMin,
  });
};
