// An .ics file into a calendar and a calendar into one: what is read, what is sent, what is
// written. RFC 5545 shapes.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  duplicateEvent,
  exportCalendar,
  importIcs,
  BadTimes,
} from "../src/contracts.ts";
import { readIcs, writeIcs } from "../src/ics.ts";
import { at, functions, google, withConnect } from "./harness.ts";

const file = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:zoned-1@example.com",
  "DTSTART;TZID=Europe/Zurich:20261209T100000",
  "DTEND;TZID=Europe/Zurich:20261209T110000",
  "SUMMARY:Plants\\, pots and soil",
  "DESCRIPTION:Bring gloves.\\nAnd a spade.",
  "RRULE:FREQ=WEEKLY;COUNT=3",
  "EXDATE;TZID=Europe/Zurich:20261216T100000",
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

await test("an .ics file's events read as Google takes them, one it cannot read named", () => {
  const { events, unreadable } = readIcs(file);
  assert.equal(events.length, 3);
  const [zoned, day, floating] = events;
  assert.deepEqual(zoned?.start, {
    dateTime: "2026-12-09T10:00:00",
    timeZone: "Europe/Zurich",
  });
  assert.equal(zoned?.summary, "Plants, pots and soil");
  assert.equal(zoned?.description, "Bring gloves.\nAnd a spade.");
  assert.deepEqual(zoned?.recurrence, [
    "RRULE:FREQ=WEEKLY;COUNT=3",
    "EXDATE;TZID=Europe/Zurich:20261216T100000",
  ]);
  assert.deepEqual(day?.end, { date: "2026-12-25" });
  assert.equal(day?.summary, "A long title that goes on and on past one line");
  assert.equal(floating?.floating, true);
  assert.deepEqual(
    unreadable.map((each) => each.uid),
    ["event 4"]
  );
});

await test("importing a file imports each event by its UID, a floating time in the calendar's zone", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.method === "GET"
        ? { timeZone: "America/New_York" }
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
  assert.deepEqual(at(imports[2]?.body, "start"), {
    dateTime: "2026-12-10T09:00:00",
    timeZone: "America/New_York",
  });
  assert.equal(at(imports[0]?.body, "iCalUID"), "zoned-1@example.com");
});

await test("a calendar exports as an .ics file that reads back the same", async () => {
  const { run } = withConnect(
    functions(),
    google((asked) =>
      asked.path.endsWith("/events")
        ? {
            items: [
              {
                description: "Bring gloves.\nAnd a spade.",
                end: {
                  dateTime: "2026-12-09T11:00:00+01:00",
                  timeZone: "Europe/Zurich",
                },
                iCalUID: "yoga1@example.com",
                id: "yoga1",
                recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"],
                start: {
                  dateTime: "2026-12-09T10:00:00+01:00",
                  timeZone: "Europe/Zurich",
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
  assert.ok(result.success.ics.includes("DTSTART:20261209T090000Z"));
  assert.ok(result.success.ics.includes("DTSTART;VALUE=DATE:20261224"));
  const back = readIcs(result.success.ics);
  assert.equal(back.events.length, 2);
  assert.equal(back.events[0]?.summary, "Yoga, with mats");
  assert.equal(back.events[0]?.description, "Bring gloves.\nAnd a spade.");
  assert.deepEqual(back.events[0]?.recurrence, ["RRULE:FREQ=WEEKLY;COUNT=3"]);
  assert.equal(result.success.events, 3);
});

await test("a long line is folded and reads back whole", () => {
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

await test("a copy of an event keeps what it is and gets its own times and a new Meet link", async () => {
  const original = {
    attendees: [
      { email: "ada@example.com", responseStatus: "accepted", self: true },
      { email: "bo@example.com", optional: true, responseStatus: "accepted" },
    ],
    colorId: "3",
    description: "Weekly",
    end: { dateTime: "2026-12-09T11:00:00Z" },
    hangoutLink: "https://meet.google.com/abc-defg-hij",
    id: "e1",
    start: { dateTime: "2026-12-09T10:00:00Z" },
    summary: "Review",
  };
  const { run, sent } = withConnect(
    functions(),
    google(() => original)
  );
  const copy = await run(
    call(duplicateEvent, {
      destination: "team@example.org",
      end: "2026-12-10T11:00:00Z",
      id: "e1",
      start: "2026-12-10T10:00:00Z",
    })
  );
  assert.ok(copy._tag === "Success", JSON.stringify(copy));
  const [, made] = sent;
  assert.equal(made?.path, "/calendar/v3/calendars/team%40example.org/events");
  assert.deepEqual(at(made?.body, "attendees"), [
    { email: "bo@example.com", optional: true },
  ]);
  assert.equal(at(made?.body, "colorId"), "3");
  assert.deepEqual(at(made?.body, "start"), {
    dateTime: "2026-12-10T10:00:00Z",
  });
  assert.equal(made?.query?.conferenceDataVersion, "1");
  const half = await run(
    call(duplicateEvent, { id: "e1", start: "2026-12-10T10:00:00Z" })
  );
  assert.ok(half._tag === "Failure" && half.failure instanceof BadTimes);
});
