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
  createEvent,
  createFocusTime,
  createOutOfOffice,
  deleteCalendar,
  deleteEvent,
  deleteRule,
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
  moveEvent,
  quickAdd,
  removeListEntry,
  respond,
  setWorkingLocation,
  shareCalendar,
  transferCalendar,
  updateCalendar,
  updateEvent,
  updateListEntry,
  updateRule,
} from "../src/contracts.ts";
import { pollEvents } from "../src/event-watch.ts";
import { settings } from "../src/settings.ts";
import { account, functions, withConnect } from "./harness.ts";

const pollOnce = defineFunction({
  description: "Test: one poll of the calendar event.",
  error: PollFailed,
  id: "google-calendar::test-paths-poll",
  input: Schema.Struct({ label: Schema.String }),
  output: Schema.Struct({ cursor: Schema.String }),
});

const served = Layer.mergeAll(
  functions([account("work")], { concurrency: 1 }),
  serve(
    implement(pollOnce, (input) => pollEvents(undefined, input.label))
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
const GROUP = "c_q3+plan@example.org";
const HOLIDAY = "en.usa#holiday@example.net";
// connect/service's Id: letters, digits, _ and -.
const EVENT = "evt_1-a";
const RULE = "user:a.b+c@example.com";

const V3 = "/calendar/v3";
const MINE_AT = `${V3}/calendars/a.b%2Bc%40example.com`;
const GROUP_AT = `${V3}/calendars/c_q3%2Bplan%40example.org`;
const HOLIDAY_AT = `${V3}/calendars/en.usa%23holiday%40example.net`;

const START = "2026-12-09T10:00:00Z";
const END = "2026-12-09T11:00:00Z";
const range = { from: "2026-12-08T00:00:00Z", to: "2026-12-15T00:00:00Z" };

// One answer every request here reads as what it asked for: an event the account is a guest of,
// a calendar, a list entry, a rule, a setting, an empty page.
const google = (): Answer => ({
  body: {
    accessRole: "owner",
    attendees: [{ email: MINE, responseStatus: "needsAction", self: true }],
    id: EVENT,
    items: [],
    role: "reader",
    scope: { type: "user", value: MINE },
    summary: "Team",
    timeZone: "America/New_York",
    value: "monday",
  },
  status: 200,
});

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
    [`POST ${MINE_AT}/events`],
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
      `POST ${MINE_AT}/events`,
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
    [`PATCH ${MINE_AT}/events/evt_1-a`],
  ],
  [
    "changing an event's guests, which reads it first",
    call(updateEvent, {
      account: "work",
      attendees: [MINE],
      calendar_id: GROUP,
      id: EVENT,
    }),
    [`GET ${GROUP_AT}/events/evt_1-a`, `PATCH ${GROUP_AT}/events/evt_1-a`],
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
    [`POST ${MINE_AT}/events/import`],
  ],
  [
    "answering an invitation",
    call(respond, {
      account: "work",
      calendar_id: MINE,
      id: EVENT,
      response: "accepted",
    }),
    [`GET ${MINE_AT}/events/evt_1-a`, `PATCH ${MINE_AT}/events/evt_1-a`],
  ],
  [
    "deleting an event",
    call(deleteEvent, {
      account: "work",
      calendar_id: MINE,
      id: EVENT,
      send_updates: "none",
    }),
    [`DELETE ${MINE_AT}/events/evt_1-a?sendUpdates=none`],
  ],
  [
    "moving an event to a group calendar",
    call(moveEvent, {
      account: "work",
      calendar_id: MINE,
      destination: GROUP,
      id: EVENT,
    }),
    [
      `POST ${MINE_AT}/events/evt_1-a/move?destination=c_q3%2Bplan%40example.org`,
    ],
  ],
  [
    "adding an event from a sentence",
    call(quickAdd, {
      account: "work",
      calendar_id: MINE,
      text: "Q3 plan/draft with a.b+c@example.com",
    }),
    [
      `POST ${MINE_AT}/events/quickAdd?text=Q3+plan%2Fdraft+with+a.b%2Bc%40example.com`,
    ],
  ],
  [
    "duplicating an event into another calendar",
    call(duplicateEvent, {
      account: "work",
      calendar_id: MINE,
      destination: GROUP,
      id: EVENT,
    }),
    [`GET ${MINE_AT}/events/evt_1-a`, `POST ${GROUP_AT}/events`],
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
    [`POST ${MINE_AT}/events/import`],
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
      `GET ${V3}/users/me/calendarList/a.b%2Bc%40example.com?fields=timeZone`,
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
    call(createOutOfOffice, { account: "work", end: END, start: START }),
    [`POST ${V3}/calendars/primary/events`],
  ],
  [
    "blocking focus time",
    call(createFocusTime, { account: "work", end: END, start: START }),
    [`POST ${V3}/calendars/primary/events`],
  ],
  [
    "setting a working location",
    call(setWorkingLocation, {
      account: "work",
      end: "2026-12-10",
      start: "2026-12-09",
      where: "home",
    }),
    [`POST ${V3}/calendars/primary/events`],
  ],
  [
    "adding a birthday",
    call(createBirthday, {
      account: "work",
      calendar_id: MINE,
      date: "2026-12-09",
      summary: "Ada's birthday",
    }),
    [`POST ${MINE_AT}/events`],
  ],
  [
    "the first poll of a watched calendar",
    call(pollOnce, { label: "team" }),
    [`GET ${MINE_AT}/events?maxResults=2500`],
  ],
  [
    "the first poll of a watched calendar whose id has a slash",
    call(pollOnce, { label: "odd" }),
    [`GET ${V3}/calendars/Q3%20plan%2Fdraft/events?maxResults=2500`],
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
    [`PATCH ${GROUP_AT}`],
  ],
  [
    "deleting a calendar",
    call(deleteCalendar, { account: "work", calendar_id: GROUP }),
    [`DELETE ${GROUP_AT}`],
  ],
  [
    "clearing the primary calendar",
    call(clearCalendar, { account: "work" }),
    [`POST ${V3}/calendars/primary/clear`],
  ],
  [
    "giving a calendar away",
    call(transferCalendar, {
      account: "work",
      calendar_id: GROUP,
      new_owner: MINE,
    }),
    [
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
      `PATCH ${V3}/users/me/calendarList/en.usa%23holiday%40example.net?colorRgbFormat=true`,
    ],
  ],
  [
    "taking a calendar off the list",
    call(removeListEntry, { account: "work", calendar_id: HOLIDAY }),
    [`DELETE ${V3}/users/me/calendarList/en.usa%23holiday%40example.net`],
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
    call(shareCalendar, {
      account: "work",
      calendar_id: GROUP,
      notify: false,
      role: "reader",
      scope_type: "user",
      scope_value: MINE,
    }),
    [`POST ${GROUP_AT}/acl?sendNotifications=false`],
  ],
  [
    "changing a sharing rule",
    call(updateRule, {
      account: "work",
      calendar_id: GROUP,
      role: "writer",
      rule_id: RULE,
    }),
    [`PATCH ${GROUP_AT}/acl/user%3Aa.b%2Bc%40example.com`],
  ],
  [
    "deleting a sharing rule",
    call(deleteRule, { account: "work", rule_id: RULE }),
    [`DELETE ${V3}/calendars/primary/acl/user%3Aa.b%2Bc%40example.com`],
  ],
  [
    "reading a setting",
    call(getSetting, { account: "work", id: "weekStart" }),
    [`GET ${V3}/users/me/settings/weekStart`],
  ],
];

for (const [name, effect, expected, answer = google] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(served, answer);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
