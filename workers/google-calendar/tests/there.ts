// What Google has, for the tests of what runs and what asks: an event and its single dates, a
// calendar, and who it is shared with, in the shapes Google documents
// (https://developers.google.com/workspace/calendar/api/v3/reference).
import type { Schema } from "effect";

import type { Route } from "./approvals.ts";

type Json = typeof Schema.Json.Type;
export type Fields = Readonly<Record<string, Json>>;

const ME = { email: "ada@example.com", responseStatus: "accepted", self: true };
export const BO = { email: "bo@example.com", responseStatus: "needsAction" };
export const CY = {
  email: "cy@example.com",
  optional: true,
  responseStatus: "accepted",
};

/** An event of the account's own that nobody else is on. */
export const OWN = {
  description: "Bring gloves",
  end: { dateTime: "2026-12-09T11:00:00-06:00", timeZone: "America/Chicago" },
  etag: '"1"',
  iCalUID: "plants@example.com",
  id: "e1",
  organizer: { email: "ada@example.com", self: true },
  start: { dateTime: "2026-12-09T10:00:00-06:00", timeZone: "America/Chicago" },
  status: "confirmed",
  summary: "Plants",
} satisfies Fields;
/** What its guests may do, as a call that invites some says it: Google leaves out what is usual. */
export const RIGHTS_NOW = {
  guests_can_invite_others_now: true,
  guests_can_modify_now: false,
} as const;
/** The same with where the links lead of what it says, as a call that invites somebody to it says both. */
export const INVITING_NOW = {
  ...RIGHTS_NOW,
  links_now: { description: [], files: [], location: [] },
} as const;
/** The same with two guests. */
export const MET = { ...OWN, attendees: [ME, BO, CY] } satisfies Fields;
/** An invitation from Bo. */
export const INVITED = {
  ...OWN,
  attendees: [{ ...BO, organizer: true }, ME],
  organizer: { email: "bo@example.com" },
} satisfies Fields;
/** A repeating event nobody else is on. */
export const SERIES = {
  ...OWN,
  recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"],
} satisfies Fields;
/** One date of it, moved on its own. */
export const MOVED_DATE = {
  ...OWN,
  id: "e1_20261216T160000Z",
  recurringEventId: "e1",
} satisfies Fields;
/** One date of it, deleted on its own: Google promises little more than the ids. */
export const GONE_DATE = {
  id: "e1_20261223T160000Z",
  recurringEventId: "e1",
  status: "cancelled",
} satisfies Fields;

const rule = (type: string, role: string, value?: string) => ({
  id: value === undefined ? type : `${type}:${value}`,
  role,
  scope: value === undefined ? { type } : { type, value },
});
export const MINE_ALONE = [rule("user", "owner", "ada@example.com")];
export const SHARED = [...MINE_ALONE, rule("user", "reader", "bo@example.com")];
export const PUBLIC = [...MINE_ALONE, rule("default", "freeBusyReader")];

// check-public: allow-next-line a made-up calendar, at the address Google gives such calendars
export const TEAM_ID = "c_team1@group.calendar.google.com";
// check-public: allow-next-line a made-up calendar, at the address Google gives such calendars
export const GARDEN_ID = "c_garden1@group.calendar.google.com";
/** Somebody else's primary calendar, which has their address. */
export const BOS = "bo@example.com";

export const CALENDAR = {
  dataOwner: "ada@example.com",
  id: TEAM_ID,
  labelProperties: {
    eventLabels: [
      { backgroundColor: "#ff0000", id: "l1", name: "Client" },
      { backgroundColor: "#00ff00", id: "l2" },
    ],
  },
  summary: "Team",
  timeZone: "America/Chicago",
} satisfies Fields;

/** The calendar in the account's list. */
export const LISTED = {
  accessRole: "owner",
  id: TEAM_ID,
  summary: "Team",
} satisfies Fields;

/** The account's own calendar, which has its address. */
const PRIMARY = { ...CALENDAR, id: "ada@example.com" } satisfies Fields;

interface World {
  /** What Google answers a change with; the event unless given. */
  readonly answers?: Json;
  readonly calendar?: Fields;
  /** The dates of the event changed on their own. */
  readonly dates?: readonly Json[];
  readonly event?: Fields;
  /** The calendars in the account's list. */
  readonly list?: readonly Json[];
  /** The calendars' rules, by who asks for them; undefined when Google refuses. */
  readonly rules?: readonly Json[];
}

/** Google with these in it; every calendar is shared as `rules` says. */
export const there =
  ({
    calendar = CALENDAR,
    dates = [],
    event = OWN,
    list = [LISTED],
    rules = SHARED,
    answers = event,
  }: World = {}): Route =>
  ({ method, path, query }) => {
    if (method !== "GET") {
      return answers;
    }
    if (path.includes("/acl/")) {
      return SHARED[1];
    }
    if (path.endsWith("/acl")) {
      return { items: [...rules] };
    }
    if (path.endsWith("/events")) {
      return query?.iCalUID === undefined
        ? { items: [] }
        : { items: [event, ...dates] };
    }
    if (path.endsWith("/calendarList")) {
      return { items: [...list] };
    }
    if (path.includes("/calendarList/")) {
      return {
        accessRole: "owner",
        id: CALENDAR.id,
        timeZone: "America/Chicago",
      };
    }
    if (path.includes("/events/")) {
      return event;
    }
    return path.endsWith("/calendars/primary")
      ? { ...calendar, id: PRIMARY.id }
      : calendar;
  };
