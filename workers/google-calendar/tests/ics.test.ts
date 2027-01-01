// An .ics file into a calendar and a calendar into one: what is read, what is sent, what is
// written. RFC 5545 shapes.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  duplicateAnyEvent,
  exportCalendar,
  importIcs,
  BadTimes,
} from "../src/contracts.ts";
import { writeIcs } from "../src/ics-write.ts";
import { readIcs } from "../src/ics.ts";
import { AS_IT_IS, allowed, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { at, functions, google, withConnect } from "./harness.ts";

const file = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:zoned-1@example.com",
  "DTSTART;TZID=America/Chicago:20261209T100000",
  "DTEND;TZID=America/Chicago:20261209T110000",
  "SUMMARY:Plants\\, pots and soil",
  "DESCRIPTION:Bring gloves.\\nAnd a spade.",
  "RRULE:FREQ=WEEKLY;COUNT=3",
  "EXDATE;TZID=America/Chicago:20261216T100000",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:day-1@example.com",
  "DTSTART;VALUE=DATE:20261224",
  "SUMMARY:A long title that goes on",
  "  and on past one line",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:floating-1@example.com",
  "DTSTART:20261210T090000",
  "DTEND:20261210T093000",
  "SUMMARY:Floating",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "SUMMARY:No uid",
  "DTSTART:20261210T090000Z",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("an .ics file's events read as Google takes them, one it cannot read named", () => {
  const { events, unreadable } = readIcs(file);
  assert.equal(events.length, 3);
  const [zoned, day, floating] = events;
  assert.deepEqual(zoned?.start, {
    dateTime: "2026-12-09T10:00:00",
    timeZone: "America/Chicago",
  });
  assert.equal(zoned?.summary, "Plants, pots and soil");
  assert.equal(zoned?.description, "Bring gloves.\nAnd a spade.");
  assert.deepEqual(zoned?.recurrence, [
    "RRULE:FREQ=WEEKLY;COUNT=3",
    "EXDATE;TZID=America/Chicago:20261216T100000",
  ]);
  assert.deepEqual(day?.end, { date: "2026-12-25" });
  assert.equal(day?.summary, "A long title that goes on and on past one line");
  assert.equal(floating?.floating, true);
  assert.deepEqual(
    unreadable.map((each) => each.uid),
    ["event 4"]
  );
});

const changeZone = "Europe/Paris";

const durationEvent = (start: string, duration: string) =>
  [
    "BEGIN:VEVENT",
    "UID:meeting",
    `DTSTART${start}`,
    `DURATION:${duration}`,
    "END:VEVENT",
  ].join("\r\n");

test.each([
  ["20270328T013000", "PT2H", "2027-03-28T04:30:00"],
  ["20271031T013000", "PT3H", "2027-10-31T03:30:00"],
  ["20270327T120000", "P1D", "2027-03-28T12:00:00"],
  ["20270327T120000", "PT24H", "2027-03-28T13:00:00"],
  ["20271024T120000", "P1W", "2027-10-31T12:00:00"],
  ["20270327T013000", "P1DT90M15S", "2027-03-28T04:00:15"],
  ["20270328T043000", "-PT2H", "2027-03-28T01:30:00"],
  ["20270115T013000", "PT2H", "2027-01-15T03:30:00"],
])("Local start %s plus %s ends at %s", (start, duration, dateTime) => {
  const { events } = readIcs(
    durationEvent(`;TZID=${changeZone}:${start}`, duration)
  );
  assert.deepEqual(events[0]?.end, { dateTime, timeZone: changeZone });
});

test("a skipped start uses the offset before the jump", () => {
  const { events } = readIcs(
    durationEvent(`;TZID=${changeZone}:20270328T023000`, "PT1H")
  );
  assert.equal(events[0]?.start.dateTime, "2027-03-28T03:30:00");
  assert.equal(events[0]?.end?.dateTime, "2027-03-28T04:30:00");
});

test("an hour from the first 02:30 ends at the second 02:30", () => {
  const { events } = readIcs(
    durationEvent(`;TZID=${changeZone}:20271031T023000`, "PT1H")
  );
  assert.equal(events[0]?.start.dateTime, "2027-10-31T02:30:00+02:00");
  assert.equal(events[0]?.end?.dateTime, "2027-10-31T02:30:00+01:00");
});

test("UTC durations cross no clock change", () => {
  const { events } = readIcs(durationEvent(":20270328T013000Z", "PT2H"));
  assert.deepEqual(events[0]?.end, { dateTime: "2027-03-28T03:30:00Z" });
});

test("an unknown zone leaves only its event unreadable", () => {
  const { events, unreadable } = readIcs(
    [
      durationEvent(";TZID=Mars/Base:20270328T013000", "PT2H"),
      "BEGIN:VEVENT",
      "UID:day",
      "DTSTART;VALUE=DATE:20270328",
      "DURATION:P2D",
      "END:VEVENT",
    ].join("\r\n")
  );
  assert.deepEqual(unreadable, [
    {
      reason: "its time zone Mars/Base is not one Google knows",
      uid: "meeting",
    },
  ]);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0]?.end, { date: "2027-03-30" });
});

test("a timed event keeps its explicit end or defaults to its start", () => {
  const { events } = readIcs(
    [
      "BEGIN:VEVENT",
      "UID:explicit",
      `DTSTART;TZID=${changeZone}:20270328T013000`,
      `DTEND;TZID=${changeZone}:20270328T033000`,
      "DURATION:PT2H",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:instant",
      `DTSTART;TZID=${changeZone}:20270328T013000`,
      "END:VEVENT",
    ].join("\r\n")
  );
  assert.equal(events.length, 2);
  assert.deepEqual(events[0]?.end, {
    dateTime: "2027-03-28T03:30:00",
    timeZone: changeZone,
  });
  assert.deepEqual(events[1]?.end, events[1]?.start);
});

test("a floating duration crosses the clock change in the destination calendar", async () => {
  const { changes, result } = await runs(
    importIcs,
    { ics: durationEvent(":20270328T013000", "PT2H") },
    ({ method }) =>
      method === "GET" ? { items: [], timeZone: changeZone } : { id: "made" }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(at(changes[0]?.body, "start"), {
    dateTime: "2027-03-28T01:30:00",
    timeZone: changeZone,
  });
  assert.deepEqual(at(changes[0]?.body, "end"), {
    dateTime: "2027-03-28T04:30:00",
    timeZone: changeZone,
  });
});

test("importing a file imports each event by its UID, a floating time in the calendar's zone", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.method === "GET"
        ? { items: [], timeZone: "America/New_York" }
        : {
            end: { date: "2026-12-25" },
            id: `imported-${String(at(asked.body, "iCalUID"))}`.replaceAll(
              /[@.]/gu,
              "-"
            ),
            start: { date: "2026-12-24" },
          }
    )
  );
  const result = await run(call(importIcs, { ics: file }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.imported.length, 3);
  assert.equal(result.success.unreadable.length, 1);
  const imports = sent.filter(
    (each) => each.path === "/calendar/v3/calendars/primary/events/import"
  );
  const imported = (uid: string) =>
    imports.find(({ body }) => at(body, "iCalUID") === uid);
  assert.deepEqual(at(imported("floating-1@example.com")?.body, "start"), {
    dateTime: "2026-12-10T09:00:00",
    timeZone: "America/New_York",
  });
  assert.ok(imported("zoned-1@example.com") !== undefined);
});

test("a calendar exports as an .ics file that reads back the same", async () => {
  const { run } = withConnect(
    functions(),
    google((asked) =>
      asked.path.endsWith("/events")
        ? {
            items: [
              {
                description: "Bring gloves.\nAnd a spade.",
                end: {
                  dateTime: "2026-12-09T11:00:00-06:00",
                  timeZone: "America/Chicago",
                },
                iCalUID: "yoga1@example.com",
                id: "yoga1",
                recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"],
                start: {
                  dateTime: "2026-12-09T10:00:00-06:00",
                  timeZone: "America/Chicago",
                },
                summary: "Yoga, with mats",
              },
              {
                end: { date: "2026-12-25" },
                id: "x",
                start: { date: "2026-12-24" },
                summary: "Holiday",
              },
              { id: "gone", status: "cancelled" },
            ],
          }
        : { id: "ada@example.com", summary: "Ada" }
    )
  );
  const result = await run(call(exportCalendar, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.ok(
    result.success.ics.includes("DTSTART;TZID=America/Chicago:20261209T100000")
  );
  assert.ok(result.success.ics.includes("DTSTART;VALUE=DATE:20261224"));
  const back = readIcs(result.success.ics);
  assert.equal(back.events.length, 2);
  assert.equal(back.events[0]?.summary, "Yoga, with mats");
  assert.equal(back.events[0]?.description, "Bring gloves.\nAnd a spade.");
  assert.deepEqual(back.events[0]?.recurrence, ["RRULE:FREQ=WEEKLY;COUNT=3"]);
  assert.equal(result.success.events, 3);
});

test("a long line is folded and reads back whole", () => {
  const long = "x".repeat(200);
  const text = writeIcs(
    "A",
    [
      {
        end: { date: "2026-12-10" },
        id: "a",
        start: { date: "2026-12-09" },
        summary: long,
      },
    ],
    new Date(0)
  );
  assert.ok(text.split("\r\n").every((line) => line.length <= 75));
  assert.equal(readIcs(text).events[0]?.summary, long);
});

test("a copy of an event keeps what it is and gets its own times and a new Meet link", async () => {
  const original = {
    attendees: [
      { email: "ada@example.com", responseStatus: "accepted", self: true },
      { email: "bo@example.com", optional: true, responseStatus: "accepted" },
    ],
    colorId: "3",
    description: "Weekly",
    end: { dateTime: "2026-12-09T11:00:00Z" },
    etag: '"1"',
    hangoutLink: "https://meet.google.com/abc-defg-hij",
    id: "e1",
    organizer: { email: "ada@example.com", self: true },
    start: { dateTime: "2026-12-09T10:00:00Z" },
    summary: "Review",
  };
  const copying = {
    calendar_name: "Ada",
    destination: "team@example.org",
    destination_name: "Ada",
    guests_can_invite_others_now: true,
    guests_can_modify_now: false,
    guests_now: 1,
    id: "e1",
    links_now: { description: [], files: [], location: [] },
    organizer_now: null,
    public_destination: false,
    repeats_now: false,
    public_details: false,
    start: "2026-12-10T10:00:00Z",
    start_now: "2026-12-09T10:00:00Z",
    summary_now: "Review",
    version: AS_IT_IS,
  };
  const has: Route = ({ path }) => {
    if (path.endsWith("/acl")) {
      return { items: [] };
    }
    return path.includes("/events") ? original : { id: "a", summary: "Ada" };
  };
  const { changes, result } = await allowed(
    duplicateAnyEvent,
    { ...copying, end: "2026-12-10T11:00:00Z" },
    has
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [made] = changes;
  assert.equal(made?.path, "/calendar/v3/calendars/team%40example.org/events");
  assert.deepEqual(at(made?.body, "attendees"), [
    { email: "bo@example.com", optional: true },
  ]);
  assert.equal(at(made?.body, "colorId"), "3");
  assert.deepEqual(at(made?.body, "start"), {
    dateTime: "2026-12-10T10:00:00Z",
  });
  assert.equal(made?.query?.conferenceDataVersion, "1");
  const half = await allowed(duplicateAnyEvent, copying, has);
  assert.ok(half.failure instanceof BadTimes);
  assert.deepEqual(half.changes, []);
});

const wholeDay = (uid: string) => [
  "BEGIN:VEVENT",
  `UID:${uid}`,
  "DTSTART;VALUE=DATE:20261224",
  "END:VEVENT",
];

test("a file's event the calendar has already is left as it is, and a UID given twice imports once", async () => {
  const { changes, result } = await runs(
    importIcs,
    {
      ics: [
        "BEGIN:VCALENDAR",
        ...wholeDay("old@example.com"),
        ...wholeDay("new@example.com"),
        ...wholeDay("new@example.com"),
        "END:VCALENDAR",
      ].join("\r\n"),
    },
    ({ method, path, query }) => {
      if (method !== "GET") {
        return { id: "made1" };
      }
      return path.endsWith("/events") && query?.iCalUID === "old@example.com"
        ? { items: [{ id: "had1", status: "confirmed" }] }
        : { items: [] };
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    already_there: [{ deleted: false, id: "had1", uid: "old@example.com" }],
    failed: [
      {
        reason: "an earlier event of the file has the same UID",
        uid: "new@example.com",
      },
    ],
    imported: [{ id: "made1", uid: "new@example.com" }],
    unreadable: [],
  });
  assert.equal(changes.length, 1);
});

test("what the reader leaves out it names, and what other writers write it reads", () => {
  const other = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:series-1@example.com",
    "DTSTART;TZID=W. Europe Standard Time:20261209T100000",
    "DURATION:PT1H30M",
    'LOCATION;ALTREP="http://example.org/room":Room 1',
    "SUMMARY:Standup",
    "RRULE:FREQ=DAILY;COUNT=5",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:This is an event reminder",
    "UID:alarm-1@example.com",
    "END:VALARM",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:series-1@example.com",
    "RECURRENCE-ID;TZID=W. Europe Standard Time:20261210T100000",
    "DTSTART;TZID=W. Europe Standard Time:20261210T120000",
    "SUMMARY:Standup, moved",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:odd-1@example.com",
    "DTSTART;TZID=Nowhere Standard Time:20261210T120000",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const { events, unreadable } = readIcs(other);
  assert.equal(events.length, 1);
  const [standup] = events;
  assert.deepEqual(standup?.start, {
    dateTime: "2026-12-09T10:00:00",
    timeZone: "Europe/Berlin",
  });
  assert.deepEqual(standup?.end, {
    dateTime: "2026-12-09T11:30:00",
    timeZone: "Europe/Berlin",
  });
  assert.equal(standup?.location, "Room 1");
  assert.equal(standup?.description, undefined);
  assert.equal(standup?.uid, "series-1@example.com");
  assert.deepEqual(
    unreadable.map((each) => each.uid),
    ["series-1@example.com", "odd-1@example.com"]
  );
});

test("an export keeps a series' wall clock, a cancelled occurrence as EXDATE and a changed one with RECURRENCE-ID", () => {
  const text = writeIcs(
    "Ada",
    [
      {
        end: {
          dateTime: "2026-12-09T10:00:00-06:00",
          timeZone: "America/Chicago",
        },
        iCalUID: "s1@example.com",
        id: "s1",
        recurrence: ["RRULE:FREQ=WEEKLY;COUNT=30"],
        start: {
          dateTime: "2026-12-09T09:00:00-06:00",
          timeZone: "America/Chicago",
        },
        summary: "Weekly",
      },
      {
        id: "s1_20261216T150000Z",
        originalStartTime: {
          dateTime: "2026-12-16T09:00:00-06:00",
          timeZone: "America/Chicago",
        },
        recurringEventId: "s1",
        status: "cancelled",
      },
      {
        end: {
          dateTime: "2026-12-23T11:00:00-06:00",
          timeZone: "America/Chicago",
        },
        iCalUID: "s1@example.com",
        id: "s1_20261223T150000Z",
        originalStartTime: {
          dateTime: "2026-12-23T09:00:00-06:00",
          timeZone: "America/Chicago",
        },
        recurringEventId: "s1",
        start: {
          dateTime: "2026-12-23T10:00:00-06:00",
          timeZone: "America/Chicago",
        },
        summary: "Weekly, later",
      },
    ],
    new Date(0)
  );
  const lines = text.split("\r\n");
  assert.ok(lines.includes("DTSTART;TZID=America/Chicago:20261209T090000"));
  assert.ok(lines.includes("EXDATE;TZID=America/Chicago:20261216T090000"));
  assert.ok(
    lines.includes("RECURRENCE-ID;TZID=America/Chicago:20261223T090000")
  );
  assert.equal(lines.filter((line) => line === "BEGIN:VEVENT").length, 2);
});

test("a repeating event at a UTC moment imports with the zone it repeats in", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) => (asked.method === "GET" ? { items: [] } : { id: "x" }))
  );
  await run(
    call(importIcs, {
      ics: "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1@example.com\r\nDTSTART:20261209T090000Z\r\nDTEND:20261209T100000Z\r\nRRULE:FREQ=WEEKLY\r\nEND:VEVENT\r\nEND:VCALENDAR",
    })
  );
  assert.deepEqual(at(sent.at(-1)?.body, "start"), {
    dateTime: "2026-12-09T09:00:00Z",
    timeZone: "UTC",
  });
});

test("floating times whose calendar zone cannot be read fail, naming why", async () => {
  const { run } = withConnect(
    functions(),
    google((asked) =>
      asked.path.includes("calendarList") ? undefined : { id: "x", items: [] }
    )
  );
  const result = await run(
    call(importIcs, {
      ics: "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:f1@example.com\r\nDTSTART:20261209T090000\r\nEND:VEVENT\r\nEND:VCALENDAR",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.imported, []);
  assert.equal(result.success.failed[0]?.uid, "f1@example.com");
});
