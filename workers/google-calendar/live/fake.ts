// A fake Google Calendar for the stand-in (packages/google-suite/live/stand-in.ts): each account's
// calendars and events in memory, answered in the shapes Google documents
// (https://developers.google.com/workspace/calendar/api/v3/reference). Made-up people only.
//
//   node packages/google-suite/live/stand-in.ts workers/google-calendar/live/fake.ts
import { Schema } from "effect";
import type { Answer, Sent } from "signalbox-connect/testing";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";

interface Attendee {
  email: string;
  responseStatus: string;
  self?: boolean;
  organizer?: boolean;
  comment?: string;
}
interface FakeEvent {
  id: string;
  summary: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
  attendees?: Attendee[];
  organizer: { email: string; self?: boolean };
  hangoutLink?: string;
  htmlLink: string;
  status: string;
  transparency?: string;
}
interface Calendar {
  entry: Record<string, unknown> & { id: string; timeZone: string };
  events: FakeEvent[];
}

const HOUR = 3_600_000;
const today = new Date();
today.setUTCHours(0, 0, 0, 0);
const at = (days: number, hours: number) =>
  new Date(today.getTime() + days * 24 * HOUR + hours * HOUR)
    .toISOString()
    .replace(".000Z", "Z");
const day = (days: number) => at(days, 0).slice(0, 10);

let next = 0;
const event = (
  owner: string,
  summary: string,
  start: FakeEvent["start"],
  end: FakeEvent["end"],
  more: Partial<FakeEvent> = {}
): FakeEvent => {
  next += 1;
  const id = `ev${next}`;
  return {
    end,
    htmlLink: `https://calendar.example.com/event?eid=${id}`,
    id,
    organizer: { email: owner, self: true },
    start,
    status: "confirmed",
    summary,
    ...more,
  };
};

const seed = (): Record<string, Record<string, Calendar>> => ({
  personal: {
    "ada@example.com": {
      entry: {
        accessRole: "owner",
        backgroundColor: "#9fe1e7",
        id: "ada@example.com",
        primary: true,
        selected: true,
        summary: "ada@example.com",
        timeZone: "Europe/Zurich",
      },
      events: [
        event(
          "ada@example.com",
          "Water the plants",
          { dateTime: at(1, 8) },
          { dateTime: at(1, 9) }
        ),
        event(
          "ada@example.com",
          "Holiday",
          { date: day(2) },
          { date: day(3) },
          { transparency: "transparent" }
        ),
      ],
    },
    "hidden@example.org": {
      entry: {
        accessRole: "reader",
        hidden: true,
        id: "hidden@example.org",
        selected: true,
        summary: "Hidden",
        timeZone: "Europe/Zurich",
      },
      events: [
        event(
          "someone@example.com",
          "Never shown",
          { dateTime: at(1, 10) },
          { dateTime: at(1, 11) }
        ),
      ],
    },
  },
  work: {
    "ada@example.net": {
      entry: {
        accessRole: "owner",
        id: "ada@example.net",
        primary: true,
        selected: true,
        summary: "Ada",
        timeZone: "America/New_York",
      },
      events: [
        event(
          "bo@example.net",
          "Planning",
          { dateTime: at(1, 8.5) },
          { dateTime: at(1, 10) },
          {
            attendees: [
              {
                email: "bo@example.net",
                organizer: true,
                responseStatus: "accepted",
              },
              {
                email: "ada@example.net",
                responseStatus: "needsAction",
                self: true,
              },
            ],
            organizer: { email: "bo@example.net" },
          }
        ),
      ],
    },
    "team@example.org": {
      entry: {
        accessRole: "writer",
        id: "team@example.org",
        selected: true,
        summary: "Team",
        timeZone: "America/New_York",
      },
      events: [
        event(
          "bo@example.net",
          "Team lunch",
          { dateTime: at(1, 12) },
          { dateTime: at(1, 13) }
        ),
      ],
    },
  },
});

const state = seed();

const calendarOf = (account: string, id: string) => {
  const calendars = state[account] ?? {};
  return id === "primary"
    ? Object.values(calendars).find((each) => each.entry.primary === true)
    : calendars[id];
};

const startOf = (each: FakeEvent) =>
  Date.parse(each.start.dateTime ?? `${each.start.date}T00:00:00Z`);
const endOf = (each: FakeEvent) =>
  Date.parse(each.end.dateTime ?? `${each.end.date}T00:00:00Z`);

const notFound: Answer = {
  body: {
    error: {
      code: 404,
      errors: [{ domain: "global", reason: "notFound" }],
      message: "Not Found",
    },
  },
  status: 404,
};
const ok = (body: unknown): Answer => ({ body, status: 200 });

type Asked = Sent & { readonly account: string };

// What the worker sends, read back with the shapes Google documents for each request.
const Time = Schema.Struct({
  date: Schema.optionalKey(Schema.String),
  dateTime: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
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
  end: Time,
  start: Time,
  summary: Schema.optionalKey(Schema.String),
});
const Patch = Schema.Struct({
  attendees: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        comment: Schema.optionalKey(Schema.String),
        email: Schema.String,
        responseStatus: Schema.String,
      })
    )
  ),
});

const calendarList = ({ account, query = {} }: Asked, id?: string) => {
  if (id !== undefined) {
    const found = calendarOf(account, id);
    return found === undefined ? notFound : ok(found.entry);
  }
  return ok({
    items: Object.values(state[account] ?? {})
      .map((each) => each.entry)
      .filter((entry) => query.showHidden === "true" || entry.hidden !== true),
    kind: "calendar#calendarList",
  });
};

const freeBusy = ({ account, body }: Asked) => {
  const asked = Schema.decodeUnknownSync(FreeBusyRequest)(body);
  const [from, to] = [Date.parse(asked.timeMin), Date.parse(asked.timeMax)];
  const busyOf = (found: Calendar) =>
    found.events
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

const listEvents = (calendar: Calendar, { query = {} }: Asked) => {
  const from = Date.parse(query.timeMin ?? "");
  const to = Date.parse(query.timeMax ?? "");
  const words = query.q?.toLowerCase();
  return ok({
    items: calendar.events
      .filter(
        (each) =>
          (Number.isNaN(to) || startOf(each) < to) &&
          (Number.isNaN(from) || endOf(each) > from)
      )
      .filter(
        (each) =>
          words === undefined || each.summary.toLowerCase().includes(words)
      )
      .toSorted((a, b) => startOf(a) - startOf(b)),
    kind: "calendar#events",
    timeZone: calendar.entry.timeZone,
  });
};

const createEvent = (calendar: Calendar, { body, query = {} }: Asked) => {
  const given = Schema.decodeUnknownSync(NewEvent)(body);
  const meet =
    given.conferenceData !== undefined && query.conferenceDataVersion === "1";
  const created = event(
    calendar.entry.id,
    given.summary ?? "",
    given.start,
    given.end,
    {
      ...(given.attendees === undefined
        ? {}
        : {
            attendees: given.attendees.map((each) => ({
              email: each.email,
              responseStatus: "needsAction",
            })),
          }),
      ...(meet ? { hangoutLink: `https://meet.example.com/${next + 1}` } : {}),
    }
  );
  calendar.events.push(created);
  return ok(created);
};

const patchEvent = (found: FakeEvent, { body }: Asked) => {
  for (const given of Schema.decodeUnknownSync(Patch)(body).attendees ?? []) {
    const guest = found.attendees?.find((each) => each.email === given.email);
    if (guest !== undefined) {
      Object.assign(guest, given);
    }
  }
  return ok(found);
};

const events = (asked: Asked, calendarId: string, eventId?: string) => {
  const calendar = calendarOf(asked.account, calendarId);
  if (calendar === undefined) {
    return notFound;
  }
  if (eventId === undefined) {
    return asked.method === "POST"
      ? createEvent(calendar, asked)
      : listEvents(calendar, asked);
  }
  const found = calendar.events.find((each) => each.id === eventId);
  if (found === undefined) {
    return notFound;
  }
  return asked.method === "PATCH" ? patchEvent(found, asked) : ok(found);
};

const fake: Fake = {
  answer: (asked) => {
    // /calendar/v3/<where>/<id>/<what>/<more>
    const parts = asked.path.split("/").map((part) => decodeURIComponent(part));
    const [where, id, what, more] = parts.slice(3);
    if (where === "users" && what === "calendarList") {
      return calendarList(asked, more);
    }
    if (asked.path === "/calendar/v3/freeBusy") {
      return freeBusy(asked);
    }
    return where === "calendars" && id !== undefined && what === "events"
      ? events(asked, id, more)
      : {
          body: {
            error: {
              code: 404,
              message: `The fake has no route for ${asked.method} ${asked.path}.`,
            },
          },
          status: 404,
        };
  },
  service: "google-calendar",
};

export default fake;
