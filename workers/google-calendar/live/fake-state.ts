// The fake's memory: each stand-in account's calendars, their events and sharing rules, and its
// settings, seeded around today. Made-up people only.
import type { Answer, Sent } from "signalbox-connect/testing";

export interface Attendee {
  email: string;
  responseStatus: string;
  self?: boolean;
  organizer?: boolean;
  comment?: string;
}
export interface Time {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}
export interface FakeEvent {
  id: string;
  iCalUID: string;
  summary: string;
  description?: string;
  location?: string;
  start: Time;
  end: Time;
  attendees?: Attendee[];
  organizer: { email: string; self?: boolean };
  hangoutLink?: string;
  htmlLink: string;
  recurrence?: string[];
  recurringEventId?: string;
  status: string;
  transparency?: string;
  eventType?: string;
}
export interface Rule {
  id: string;
  role: string;
  scope: { type: string; value?: string };
}
export interface Calendar {
  entry: Record<string, unknown> & { id: string; timeZone: string };
  info: {
    id: string;
    summary: string;
    timeZone: string;
    description?: string;
    location?: string;
    dataOwner?: string;
  };
  events: FakeEvent[];
  acl: Rule[];
}
export interface AccountState {
  calendars: Record<string, Calendar>;
  settings: { id: string; value: string }[];
}

export type Asked = Sent & { readonly account: string };

const HOUR = 3_600_000;
const today = new Date();
today.setUTCHours(0, 0, 0, 0);
const at = (days: number, hours: number) =>
  new Date(today.getTime() + days * 24 * HOUR + hours * HOUR)
    .toISOString()
    .replace(".000Z", "Z");
const day = (days: number) => at(days, 0).slice(0, 10);

let next = 0;
/** A fresh id, in Google's letters (a to v and digits). */
export const freshId = () => {
  next += 1;
  return `ev${next}`;
};

export const event = (
  owner: string,
  summary: string,
  start: Time,
  end: Time,
  more: Partial<FakeEvent> = {}
): FakeEvent => {
  const id = more.id ?? freshId();
  return {
    end,
    htmlLink: `https://calendar.example.com/event?eid=${id}`,
    iCalUID: `${id}@calendar.example.com`,
    id,
    organizer: { email: owner, self: true },
    start,
    status: "confirmed",
    summary,
    ...more,
  };
};

const calendar = (
  entry: Calendar["entry"],
  events: FakeEvent[],
  owner?: string
): Calendar => ({
  acl:
    owner === undefined
      ? []
      : [
          {
            id: `user:${owner}`,
            role: "owner",
            scope: { type: "user", value: owner },
          },
        ],
  entry,
  events,
  info: {
    id: entry.id,
    summary: typeof entry.summary === "string" ? entry.summary : entry.id,
    timeZone: entry.timeZone,
  },
});

const settingsFor = (zone: string) => [
  { id: "timezone", value: zone },
  { id: "locale", value: "en" },
  { id: "weekStart", value: "1" },
  { id: "format24HourTime", value: "true" },
];

export const state: Record<string, AccountState> = {
  personal: {
    calendars: {
      "ada@example.com": calendar(
        {
          accessRole: "owner",
          backgroundColor: "#9fe1e7",
          id: "ada@example.com",
          primary: true,
          selected: true,
          summary: "ada@example.com",
          timeZone: "Europe/Zurich",
        },
        [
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
          event(
            "ada@example.com",
            "Yoga",
            { dateTime: at(1, 17), timeZone: "Europe/Zurich" },
            { dateTime: at(1, 18), timeZone: "Europe/Zurich" },
            { recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"] }
          ),
        ],
        "ada@example.com"
      ),
      "hidden@example.org": calendar(
        {
          accessRole: "reader",
          hidden: true,
          id: "hidden@example.org",
          selected: true,
          summary: "Hidden",
          timeZone: "Europe/Zurich",
        },
        [
          event(
            "someone@example.com",
            "Never shown",
            { dateTime: at(1, 10) },
            { dateTime: at(1, 11) }
          ),
        ]
      ),
    },
    settings: settingsFor("Europe/Zurich"),
  },
  work: {
    calendars: {
      "ada@example.net": calendar(
        {
          accessRole: "owner",
          id: "ada@example.net",
          primary: true,
          selected: true,
          summary: "Ada",
          timeZone: "America/New_York",
        },
        [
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
        "ada@example.net"
      ),
      "team@example.org": calendar(
        {
          accessRole: "writer",
          id: "team@example.org",
          selected: true,
          summary: "Team",
          timeZone: "America/New_York",
        },
        [
          event(
            "bo@example.net",
            "Team lunch",
            { dateTime: at(1, 12) },
            { dateTime: at(1, 13) }
          ),
        ]
      ),
    },
    settings: settingsFor("America/New_York"),
  },
};

export const calendarOf = (account: string, id: string) => {
  const calendars = state[account]?.calendars ?? {};
  return id === "primary"
    ? Object.values(calendars).find((each) => each.entry.primary === true)
    : calendars[id];
};

export const startOf = (each: FakeEvent) =>
  Date.parse(each.start.dateTime ?? `${each.start.date}T00:00:00Z`);
export const endOf = (each: FakeEvent) =>
  Date.parse(each.end.dateTime ?? `${each.end.date}T00:00:00Z`);

const STEP: Readonly<Record<string, number>> = {
  DAILY: 24 * HOUR,
  WEEKLY: 7 * 24 * HOUR,
};

const shift = (time: Time, by: number): Time =>
  time.dateTime === undefined
    ? {
        date: new Date(Date.parse(`${time.date}T00:00:00Z`) + by)
          .toISOString()
          .slice(0, 10),
      }
    : {
        ...time,
        dateTime: new Date(Date.parse(time.dateTime) + by)
          .toISOString()
          .replace(".000Z", "Z"),
      };

/** The occurrences of a repeating event; the fake reads only FREQ=DAILY|WEEKLY with COUNT. */
export const occurrences = (series: FakeEvent): FakeEvent[] => {
  const rule =
    series.recurrence?.find((line) => line.startsWith("RRULE:")) ?? "";
  const step = STEP[/FREQ=(?<freq>\w+)/u.exec(rule)?.groups?.freq ?? ""];
  const count = Number(/COUNT=(?<count>\d+)/u.exec(rule)?.groups?.count ?? 0);
  if (step === undefined || count === 0) {
    return [series];
  }
  return Array.from({ length: count }, (_, index) => {
    const start = shift(series.start, index * step);
    const stamp = (start.dateTime ?? start.date ?? "").replaceAll(/[-:]/gu, "");
    const { recurrence: _rule, ...rest } = series;
    return {
      ...rest,
      end: shift(series.end, index * step),
      id: `${series.id}_${stamp}`,
      recurringEventId: series.id,
      start,
    };
  });
};

export const ok = (body: unknown): Answer => ({ body, status: 200 });
export const empty: Answer = { body: null, status: 204 };
export const notFound: Answer = {
  body: {
    error: {
      code: 404,
      errors: [{ domain: "global", reason: "notFound" }],
      message: "Not Found",
    },
  },
  status: 404,
};
