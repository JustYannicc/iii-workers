// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query, through connect's stand-in. Calendar ids are addresses, so
// their `+`, `@` and `#` go encoded inside one segment.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { PollFailed } from "iii-effect-adapters/changes";
import { test } from "vitest";

import {
  agenda,
  clearCalendar,
  createBirthday,
  createAnyEvent,
  createEvent,
  createFocusTime,
  createOutOfOffice,
  deleteAnyEvent,
  deleteCalendar,
  deleteEvent,
  deleteRule,
  duplicateAnyEvent,
  duplicateEvent,
  exportCalendar,
  getCalendar,
  getEvent,
  getListEntry,
  getRule,
  getSetting,
  importEvent,
  importIcs,
  listEvents,
  listInstances,
  listRules,
  moveAnyEvent,
  moveEvent,
  quickAdd,
  removeListEntry,
  respond,
  setWorkingLocation,
  shareCalendar,
  transferCalendar,
  updateAnyCalendar,
  updateAnyEvent,
  updateCalendar,
  updateEvent,
  updateListEntry,
  updateRule,
  watchEvent,
} from "../src/contracts.ts";
import { eventWatching } from "../src/event-watch-one.ts";
import { pollEvents } from "../src/event-watch.ts";
import { fingerprintOf } from "../src/fingerprint.ts";
import { settings } from "../src/settings.ts";
import { FROM_HARNESS, gated, once } from "./approvals.ts";
import { account, functions, withConnect } from "./harness.ts";

const pollOnce = defineFunction({
  description: "Test: one poll of the calendar event.",
  error: PollFailed,
  id: "google-calendar::test-paths-poll",
  input: Schema.Struct({ label: Schema.String }),
  output: Schema.Struct({ cursor: Schema.String }),
});

const served = Layer.mergeAll(
  gated,
  functions([account("work")], { concurrency: 1 }),
  Layer.merge(
    eventWatching.layer,
    serve(implement(pollOnce, (input) => pollEvents(undefined, input.label)))
  ).pipe(
    Layer.provide(
      settings.of({
        agendaDays: 7,
        concurrency: 1,
        dueLimit: 1000,
        eventAttempts: 5,
        mostEvents: 250,
        pollSeconds: 60,
        watchAccount: "work",
        watchCalendars: [
          { calendar: "a.b+c@example.com", label: "team" },
          { calendar: "Q3 plan/draft", label: "odd" },
        ],
      })
    )
  )
);

// A person's address, a group calendar's id and a holiday calendar's id, as Google names them.
const MINE = "a.b+c@example.com";
// check-public: allow-next-line a made-up calendar, at the address Google gives such calendars
const GROUP = "c_q3+plan@group.calendar.google.com";
const HOLIDAY = "en.usa#holiday@example.net";
// connect/service's Id: letters, digits, _ and -.
const EVENT = "evt_1-a";
const RULE = "user:a.b+c@example.com";

const V3 = "/calendar/v3";
const MINE_AT = `${V3}/calendars/a.b%2Bc%40example.com`;
/** What a watch asks for: nothing of an event but that it changed. */
const WATCHED =
  "fields=updated%2CnextPageToken%2CnextSyncToken%2Citems%28id%2Cstatus%2Ccreated%2Cupdated%2CrecurringEventId%29&maxResults=2500";
const GROUP_AT = `${V3}/calendars/${encodeURIComponent(GROUP)}`;
const HOLIDAY_AT = `${V3}/calendars/en.usa%23holiday%40example.net`;

/** The look at which address is the account's own. */
const OWNER = `GET ${V3}/calendars/primary`;

const START = "2026-12-09T10:00:00Z";
const END = "2026-12-09T11:00:00Z";
const range = { from: "2026-12-08T00:00:00Z", to: "2026-12-15T00:00:00Z" };

/** What the person knows the event and its calendar by, as google answers them. */
const onTeam = { account: "work", calendar_name: "Team" };
const ACL = "acl?maxResults=250";

// One answer every request here reads as what it asked for: an event the account is a guest of,
// a calendar, a list entry, a rule, a setting, an empty page.
const ANSWER = {
  accessRole: "owner",
  attendees: [{ email: MINE, responseStatus: "needsAction", self: true }],
  dataOwner: MINE,
  etag: '"1"',
  id: EVENT,
  items: [],
  organizer: { self: true },
  role: "reader",
  scope: { type: "user", value: MINE },
  start: { dateTime: START },
  summary: "Team",
  timeZone: "America/New_York",
  value: "monday",
};
const google = (): Answer => ({ body: ANSWER, status: 200 });

const asRead = {
  ...onTeam,
  guests_now: 0,
  id: EVENT,
  organizer_now: null,
  repeats_now: false,
  start_now: START,
  summary_now: "Team",
  version: fingerprintOf(ANSWER),
};

/** The account's own calendar, which has its address. */
const mine: Answer = { body: { id: MINE, summary: "Team" }, status: 200 };

/** The same, each calendar shared with nobody. */
const alone = (sent: Sent): Answer =>
  sent.path.endsWith("/acl")
    ? {
        body: {
          items: [
            { id: "me", role: "owner", scope: { type: "user", value: MINE } },
          ],
        },
        status: 200,
      }
    : google();

// A calendar's events in two pages.
const paged = (sent: Sent): Answer =>
  sent.path.endsWith("/events") && sent.query?.pageToken === undefined
    ? { body: { items: [], nextPageToken: "p2" }, status: 200 }
    : google();

const ics = (...lines: string[]) =>
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    ...lines,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
  answer?: (sent: Sent) => Answer,
];

const cases: readonly Case[] = [
  [
    "reading an event",
    call(getEvent, { account: "work", calendar_id: MINE, id: EVENT }),
    [`GET ${MINE_AT}/events/evt_1-a`],
  ],
  [
    "reading an event of the primary calendar",
    call(getEvent, { account: "work", id: EVENT }),
    [`GET ${V3}/calendars/primary/events/evt_1-a`],
  ],
  [
    "listing a holiday calendar's events",
    call(listEvents, {
      account: "work",
      calendar_id: HOLIDAY,
      query: "Q3 plan/draft",
    }),
    [
      `GET ${HOLIDAY_AT}/events?maxResults=250&q=Q3+plan%2Fdraft&singleEvents=false`,
    ],
  ],
  [
    "listing a series' occurrences",
    call(listInstances, { account: "work", calendar_id: GROUP, id: EVENT }),
    [`GET ${GROUP_AT}/events/evt_1-a/instances?maxResults=250`],
  ],
  [
    "creating an event at moments",
    call(createEvent, {
      account: "work",
      calendar_id: MINE,
      end: END,
      start: START,
      summary: "Q3 plan/draft",
    }),
    [OWNER, `GET ${MINE_AT}/${ACL}`, `POST ${MINE_AT}/events`],
  ],
  [
    "creating an event at local times, in the calendar's zone",
    call(createEvent, {
      account: "work",
      calendar_id: MINE,
      end: "2026-12-09T11:00",
      start: "2026-12-09T10:00",
      summary: "Q3 plan/draft",
    }),
    [
      `GET ${V3}/users/me/calendarList/a.b%2Bc%40example.com?fields=timeZone`,
      OWNER,
      `GET ${MINE_AT}/${ACL}`,
      `POST ${MINE_AT}/events`,
    ],
  ],
  [
    "creating an event with guests",
    once(createAnyEvent, {
      ...onTeam,
      attendees: [GROUP],
      calendar_id: MINE,
      end: END,
      public_calendar: false,
      start: START,
      summary: "Q3 plan/draft",
    }),
    [
      `GET ${MINE_AT}`,
      `GET ${MINE_AT}/${ACL}`,
      `POST ${MINE_AT}/events?sendUpdates=externalOnly`,
    ],
  ],
  [
    "changing an event",
    call(updateEvent, {
      account: "work",
      calendar_id: MINE,
      id: EVENT,
      summary: "Q3 plan/draft",
    }),
    [
      OWNER,
      `GET ${MINE_AT}/events/evt_1-a`,
      `GET ${MINE_AT}/${ACL}`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `PATCH ${MINE_AT}/events/evt_1-a?sendUpdates=none`,
    ],
  ],
  [
    "changing an event's guests",
    once(updateAnyEvent, {
      ...asRead,
      add_guests: [GROUP],
      guests_can_invite_others_now: true,
      guests_can_modify_now: false,
      calendar_id: GROUP,
      links_now: { description: [], files: [], location: [] },
      public_calendar: false,
    }),
    [
      `GET ${GROUP_AT}`,
      `GET ${GROUP_AT}/events/evt_1-a`,
      `GET ${GROUP_AT}/${ACL}`,
      `GET ${GROUP_AT}/events/evt_1-a`,
      `PATCH ${GROUP_AT}/events/evt_1-a?sendUpdates=externalOnly`,
    ],
  ],
  [
    "changing a series, whose single dates are looked at by its UID",
    call(updateEvent, {
      account: "work",
      calendar_id: MINE,
      id: EVENT,
      summary: "Q3 plan/draft",
    }),
    [
      OWNER,
      `GET ${MINE_AT}/events/evt_1-a`,
      `GET ${MINE_AT}/events?iCalUID=a.b%2Bc%40example.com&maxResults=250&showDeleted=true`,
      `GET ${MINE_AT}/${ACL}`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `PATCH ${MINE_AT}/events/evt_1-a?sendUpdates=none`,
    ],
    (sent) =>
      sent.path.endsWith("/events/evt_1-a")
        ? {
            body: {
              etag: '"1"',
              iCalUID: "a.b+c@example.com",
              id: EVENT,
              organizer: { self: true },
              recurrence: ["RRULE:FREQ=DAILY"],
            },
            status: 200,
          }
        : google(),
  ],

  [
    "importing an event",
    call(importEvent, {
      account: "work",
      calendar_id: MINE,
      end: END,
      ical_uid: "a.b+c@example.com",
      start: START,
      summary: "Q3 plan/draft",
    }),
    [
      OWNER,
      `GET ${MINE_AT}/${ACL}`,
      `GET ${MINE_AT}/events?iCalUID=a.b%2Bc%40example.com&showDeleted=true`,
      `POST ${MINE_AT}/events/import`,
    ],
  ],
  [
    "answering an invitation",
    once(respond, { ...asRead, calendar_id: MINE, response: "accepted" }),
    [
      `GET ${MINE_AT}`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `PATCH ${MINE_AT}/events/evt_1-a?sendUpdates=externalOnly`,
    ],
  ],

  [
    "deleting an event",
    call(deleteEvent, { account: "work", calendar_id: MINE, id: EVENT }),
    [
      OWNER,
      `GET ${MINE_AT}/events/evt_1-a`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `DELETE ${MINE_AT}/events/evt_1-a?sendUpdates=none`,
    ],
  ],
  [
    "deleting an event others are on",
    once(deleteAnyEvent, {
      ...asRead,
      calendar_id: MINE,
      send_updates: "all",
      status_now: null,
    }),
    [
      `GET ${MINE_AT}`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `DELETE ${MINE_AT}/events/evt_1-a?sendUpdates=all`,
    ],
  ],

  [
    "moving an event to another calendar of the person's own",
    call(moveEvent, {
      account: "work",
      calendar_id: MINE,
      destination: GROUP,
      id: EVENT,
    }),
    [
      `GET ${MINE_AT}/events/evt_1-a`,
      OWNER,
      `GET ${MINE_AT}/${ACL}`,
      `GET ${GROUP_AT}/${ACL}`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `POST ${MINE_AT}/events/evt_1-a/move?destination=${encodeURIComponent(GROUP)}&sendUpdates=none`,
    ],
    alone,
  ],
  [
    "moving an event to a group calendar",
    once(moveAnyEvent, {
      ...asRead,
      has_label_now: false,
      calendar_id: MINE,
      destination: GROUP,
      destination_name: "Team",
      public_destination: false,
    }),
    [
      `GET ${MINE_AT}`,
      `GET ${GROUP_AT}`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `GET ${GROUP_AT}/${ACL}`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `POST ${MINE_AT}/events/evt_1-a/move?destination=${encodeURIComponent(GROUP)}&sendUpdates=externalOnly`,
    ],
  ],

  [
    "adding an event from a sentence",
    once(quickAdd, {
      ...onTeam,
      calendar_id: MINE,
      public_calendar: false,
      text: "Q3 plan/draft with a.b+c@example.com",
    }),
    [
      `GET ${MINE_AT}`,
      `GET ${MINE_AT}/${ACL}`,
      `POST ${MINE_AT}/events/quickAdd?sendUpdates=externalOnly&text=Q3+plan%2Fdraft+with+a.b%2Bc%40example.com`,
    ],
  ],

  [
    "duplicating an event into another calendar of the person's own",
    call(duplicateEvent, {
      account: "work",
      calendar_id: MINE,
      destination: GROUP,
      id: EVENT,
    }),
    [
      `GET ${MINE_AT}/events/evt_1-a`,
      `GET ${GROUP_AT}/${ACL}`,
      `POST ${GROUP_AT}/events?sendUpdates=none`,
    ],
    alone,
  ],
  [
    "duplicating an event into a group calendar",
    once(duplicateAnyEvent, {
      ...asRead,
      calendar_id: MINE,
      destination: GROUP,
      destination_name: "Team",
      public_destination: false,
      public_details: false,
    }),
    [
      `GET ${MINE_AT}`,
      `GET ${GROUP_AT}`,
      `GET ${MINE_AT}/events/evt_1-a`,
      `GET ${GROUP_AT}/${ACL}`,
      `POST ${GROUP_AT}/events?sendUpdates=externalOnly`,
    ],
  ],

  [
    "importing an .ics file",
    call(importIcs, {
      account: "work",
      calendar_id: MINE,
      ics: ics(
        "UID:u1@example.com",
        "DTSTART:20261209T100000Z",
        "DTEND:20261209T110000Z"
      ),
    }),
    [
      OWNER,
      `GET ${MINE_AT}/${ACL}`,
      `GET ${MINE_AT}/events?iCalUID=u1%40example.com&showDeleted=true`,
      `POST ${MINE_AT}/events/import`,
    ],
  ],
  [
    "importing an .ics file with floating times, in the calendar's zone",
    call(importIcs, {
      account: "work",
      calendar_id: MINE,
      ics: ics(
        "UID:u1@example.com",
        "DTSTART:20261209T100000",
        "DTEND:20261209T110000"
      ),
    }),
    [
      OWNER,
      `GET ${MINE_AT}/${ACL}`,
      `GET ${V3}/users/me/calendarList/a.b%2Bc%40example.com?fields=timeZone`,
      `GET ${MINE_AT}/events?iCalUID=u1%40example.com&showDeleted=true`,
      `POST ${MINE_AT}/events/import`,
    ],
  ],
  [
    "exporting a calendar, following its pages",
    call(exportCalendar, { account: "work", calendar_id: HOLIDAY }),
    [
      `GET ${HOLIDAY_AT}`,
      `GET ${HOLIDAY_AT}/events?maxResults=2500`,
      `GET ${HOLIDAY_AT}/events?maxResults=2500&pageToken=p2`,
    ],
    paged,
  ],
  [
    "the agenda of named calendars",
    call(agenda, { ...range, account: "work", calendar_ids: [MINE, HOLIDAY] }),
    [
      `GET ${MINE_AT}/events?maxResults=250&orderBy=startTime&singleEvents=true&timeMax=2026-12-15T00%3A00%3A00Z&timeMin=2026-12-08T00%3A00%3A00Z`,
      `GET ${HOLIDAY_AT}/events?maxResults=250&orderBy=startTime&singleEvents=true&timeMax=2026-12-15T00%3A00%3A00Z&timeMin=2026-12-08T00%3A00%3A00Z`,
    ],
  ],
  [
    "marking out of office",
    once(createOutOfOffice, {
      account: "work",
      end: END,
      public_calendar: false,
      start: START,
    }),
    [
      `GET ${V3}/calendars/primary/${ACL}`,
      `POST ${V3}/calendars/primary/events`,
    ],
  ],
  [
    "blocking focus time",
    call(createFocusTime, { account: "work", end: END, start: START }),
    [
      `GET ${V3}/calendars/primary/${ACL}`,
      `POST ${V3}/calendars/primary/events`,
    ],
  ],
  [
    "setting a working location",
    once(setWorkingLocation, {
      account: "work",
      public_calendar: false,
      end: "2026-12-10",
      start: "2026-12-09",
      where: "home",
    }),
    [
      `GET ${V3}/calendars/primary/${ACL}`,
      `POST ${V3}/calendars/primary/events`,
    ],
  ],
  [
    "adding a birthday",
    call(createBirthday, {
      account: "work",
      calendar_id: MINE,
      date: "2026-12-09",
      summary: "Ada's birthday",
    }),
    [OWNER, `POST ${MINE_AT}/events`],
  ],
  [
    "watching one event on a shared calendar",
    call(watchEvent, {
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      thing: { account: "work", calendar_id: MINE, calendar_event_id: EVENT },
      watch_id: "w1",
    }),
    [
      `GET ${MINE_AT}/events/evt_1-a?fields=status%2Cstart%2Cend%2Cupdated%2Crecurrence%2Cattendees%28responseStatus%2Cself%29`,
    ],
  ],
  [
    "the first poll of a watched calendar",
    call(pollOnce, { label: "team" }),
    [`GET ${MINE_AT}/events?${WATCHED}`],
  ],
  [
    "the first poll of a watched calendar whose id has a slash",
    call(pollOnce, { label: "odd" }),
    [`GET ${V3}/calendars/Q3%20plan%2Fdraft/events?${WATCHED}`],
  ],
  [
    "reading a calendar",
    call(getCalendar, { account: "work", calendar_id: GROUP }),
    [`GET ${GROUP_AT}`],
  ],
  [
    "reading the primary calendar",
    call(getCalendar, { account: "work" }),
    [`GET ${V3}/calendars/primary`],
  ],
  [
    "changing a calendar",
    call(updateCalendar, {
      account: "work",
      calendar_id: GROUP,
      summary: "Q3 plan/draft",
    }),
    [`GET ${GROUP_AT}`, `GET ${GROUP_AT}/${ACL}`, `PATCH ${GROUP_AT}`],
  ],
  [
    "changing a calendar others see on the internet",
    once(updateAnyCalendar, {
      ...onTeam,
      calendar_id: GROUP,
      labels_gone: [],
      public_calendar: false,
      summary: "Q3 plan/draft",
    }),
    [`GET ${GROUP_AT}`, `GET ${GROUP_AT}/${ACL}`, `PATCH ${GROUP_AT}`],
  ],

  [
    "deleting a calendar",
    once(deleteCalendar, { ...onTeam, calendar_id: GROUP }),
    [
      `GET ${GROUP_AT}`,
      `GET ${V3}/users/me/calendarList?maxResults=250&showHidden=true`,
      `DELETE ${GROUP_AT}`,
    ],
  ],

  [
    "clearing the primary calendar",
    once(clearCalendar, { ...onTeam, address_now: MINE }),
    [`GET ${V3}/calendars/primary`, `POST ${V3}/calendars/primary/clear`],
  ],

  [
    "giving a calendar away",
    once(transferCalendar, {
      ...onTeam,
      calendar_id: GROUP,
      new_owner: MINE,
      owner_now: MINE,
    }),
    [
      `GET ${GROUP_AT}`,
      `GET ${V3}/users/me/calendarList?maxResults=250&showHidden=true`,
      `POST ${GROUP_AT}/transferOwnership?newDataOwner=a.b%2Bc%40example.com&useAdminAccess=true`,
    ],
  ],

  [
    "reading a calendar's list entry",
    call(getListEntry, { account: "work", calendar_id: MINE }),
    [`GET ${V3}/users/me/calendarList/a.b%2Bc%40example.com`],
  ],
  [
    "reading the primary calendar's list entry",
    call(getListEntry, { account: "work" }),
    [`GET ${V3}/users/me/calendarList/primary`],
  ],
  [
    "changing a list entry's colour",
    call(updateListEntry, {
      account: "work",
      calendar_id: HOLIDAY,
      color: "#9fe1e7",
    }),
    [
      `GET ${V3}/users/me/calendarList/en.usa%23holiday%40example.net`,
      `PATCH ${V3}/users/me/calendarList/en.usa%23holiday%40example.net?colorRgbFormat=true`,
    ],
  ],
  [
    "taking a calendar off the list",
    once(removeListEntry, {
      account: "work",
      calendar_id: HOLIDAY,
      name_now: "Team",
    }),
    [
      `GET ${V3}/users/me/calendarList/en.usa%23holiday%40example.net`,
      `GET ${V3}/calendars/primary`,
      `DELETE ${V3}/users/me/calendarList/en.usa%23holiday%40example.net`,
    ],
    // Google keeps the account's own on its list, so this one is somebody else's.
    () => ({ body: { ...ANSWER, dataOwner: "bo@example.com" }, status: 200 }),
  ],
  [
    "listing a calendar's sharing rules",
    call(listRules, { account: "work", calendar_id: GROUP }),
    [`GET ${GROUP_AT}/acl`],
  ],
  [
    "listing the primary calendar's sharing rules",
    call(listRules, { account: "work" }),
    [`GET ${V3}/calendars/primary/acl`],
  ],
  [
    "reading a sharing rule",
    call(getRule, { account: "work", calendar_id: GROUP, rule_id: RULE }),
    [`GET ${GROUP_AT}/acl/user%3Aa.b%2Bc%40example.com`],
  ],
  [
    "sharing a calendar",
    once(shareCalendar, {
      ...onTeam,
      calendar_id: GROUP,
      notify: false,
      role: "reader",
      scope_type: "user",
      scope_value: MINE,
    }),
    [`GET ${GROUP_AT}`, `POST ${GROUP_AT}/acl?sendNotifications=false`],
  ],
  [
    "changing a sharing rule",
    once(updateRule, {
      ...onTeam,
      calendar_id: GROUP,
      role: "writer",
      role_now: "reader",
      rule_id: RULE,
    }),
    [
      `GET ${GROUP_AT}`,
      `GET ${GROUP_AT}/acl/user%3Aa.b%2Bc%40example.com`,
      `PATCH ${GROUP_AT}/acl/user%3Aa.b%2Bc%40example.com`,
    ],
  ],
  [
    "deleting a sharing rule",
    once(deleteRule, { ...onTeam, rule_id: RULE }),
    [
      `GET ${V3}/calendars/primary`,
      `DELETE ${V3}/calendars/primary/acl/user%3Aa.b%2Bc%40example.com`,
    ],
  ],
  [
    "reading a setting",
    call(getSetting, { account: "work", id: "weekStart" }),
    [`GET ${V3}/users/me/settings/weekStart`],
  ],
];

for (const [name, effect, expected, answer = google] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(
      served,
      (asked) =>
        asked.path === `${V3}/calendars/primary` ? mine : answer(asked),
      FROM_HARNESS
    );
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
