// The functions that list, change, move, import and delete events, against a stand-in for connect:
// what is sent to Google Calendar and what comes back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  createEvent,
  deleteEvent,
  importEvent,
  listEvents,
  listInstances,
  moveEvent,
  quickAdd,
  updateEvent,
} from "../src/contracts.ts";
import { at, functions, google, withConnect } from "./harness.ts";

// A repeating event as Google documents it
// (https://developers.google.com/workspace/calendar/api/v3/reference/events#resource).
const series = {
  attendees: [
    { email: "ada@example.com", responseStatus: "accepted", self: true },
    { email: "bo@example.com", responseStatus: "declined" },
  ],
  end: { dateTime: "2026-12-09T18:00:00+01:00", timeZone: "Europe/Zurich" },
  iCalUID: "yoga1@example.com",
  id: "yoga1",
  recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
  start: { dateTime: "2026-12-09T17:00:00+01:00", timeZone: "Europe/Zurich" },
  status: "confirmed",
  summary: "Yoga",
};
const occurrence = {
  ...series,
  id: "yoga1_20261216T160000Z",
  recurrence: undefined,
  recurringEventId: "yoga1",
};
const { recurrence: _none, ...single } = occurrence;

await test("a calendar's list gives repeating events once with their recurrence, unless asked for each occurrence", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.query?.singleEvents === "true"
        ? { items: [single], nextPageToken: "p2" }
        : { items: [series] }
    )
  );
  const once = await run(
    call(listEvents, { account: "work", calendar_id: "ada@example.com" })
  );
  assert.ok(once._tag === "Success");
  assert.deepEqual(once.success.events[0]?.recurrence, [
    "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3",
  ]);
  assert.equal(once.success.events[0]?.ical_uid, "yoga1@example.com");
  assert.equal(once.success.next_page_token, null);
  assert.deepEqual(sent[0]?.query, {
    maxResults: "250",
    singleEvents: "false",
  });
  const each = await run(
    call(listEvents, {
      from: "2026-12-08T00:00Z",
      single_events: true,
      to: "2026-12-31T00:00:00Z",
      updated_since: "2026-12-01T00:00:00Z",
    })
  );
  assert.ok(each._tag === "Success");
  assert.equal(each.success.events[0]?.recurring_event_id, "yoga1");
  assert.equal(each.success.next_page_token, "p2");
  assert.deepEqual(sent[1]?.query, {
    maxResults: "250",
    orderBy: "startTime",
    singleEvents: "true",
    timeMax: "2026-12-31T00:00:00Z",
    timeMin: "2026-12-08T00:00:00Z",
    updatedMin: "2026-12-01T00:00:00Z",
  });
});

await test("a repeating event's occurrences come from its instances", async () => {
  const { run, sent } = withConnect(
    functions(),
    google(() => ({ items: [single] }))
  );
  const result = await run(call(listInstances, { id: "yoga1", limit: 10 }));
  assert.ok(result._tag === "Success");
  assert.equal(
    sent[0]?.path,
    "/calendar/v3/calendars/primary/events/yoga1/instances"
  );
  assert.equal(result.success.events[0]?.id, "yoga1_20261216T160000Z");
});

await test("a repeating event with a moment and no time zone asks the calendar for its zone", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.method === "GET" ? { timeZone: "Europe/Zurich" } : series
    )
  );
  const result = await run(
    call(createEvent, {
      end: "2026-12-09T18:00:00+01:00",
      recurrence: [
        "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3",
        "EXDATE;TZID=Europe/Zurich:20261223T170000",
      ],
      start: "2026-12-09T17:00:00+01:00",
      summary: "Yoga",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(sent[0]?.path, "/calendar/v3/users/me/calendarList/primary");
  assert.deepEqual(at(sent[1]?.body, "recurrence"), [
    "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3",
    "EXDATE;TZID=Europe/Zurich:20261223T170000",
  ]);
  assert.deepEqual(at(sent[1]?.body, "start"), {
    dateTime: "2026-12-09T17:00:00+01:00",
    timeZone: "Europe/Zurich",
  });
  const refused = await run(
    call(createEvent, {
      end: "2026-12-10",
      recurrence: ["FREQ=WEEKLY"],
      start: "2026-12-09",
      summary: "x",
    })
  );
  assert.ok(refused._tag === "Failure");
});

await test("changing the guests keeps the answers of those kept, and only given fields are sent", async () => {
  const { run, sent } = withConnect(
    functions(),
    google(() => series)
  );
  const result = await run(
    call(updateEvent, {
      attendees: ["Bo@example.com", "cy@example.com"],
      busy: false,
      id: "yoga1",
      meet: true,
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=5"],
      send_updates: "all",
      summary: "Yoga, longer",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const [read, patch] = sent;
  assert.equal(read?.method, "GET");
  assert.equal(patch?.method, "PATCH");
  assert.deepEqual(patch?.query, {
    conferenceDataVersion: "1",
    sendUpdates: "all",
  });
  assert.deepEqual(at(patch?.body, "attendees"), [
    { email: "bo@example.com", optional: false, responseStatus: "declined" },
    { email: "cy@example.com" },
  ]);
  assert.equal(at(patch?.body, "transparency"), "transparent");
  assert.equal(at(patch?.body, "summary"), "Yoga, longer");
  assert.equal(at(patch?.body, "start"), undefined);
  assert.equal(
    at(
      patch?.body,
      "conferenceData",
      "createRequest",
      "conferenceSolutionKey",
      "type"
    ),
    "hangoutsMeet"
  );
});

await test("deleting, moving, importing and quick-adding send what Google asks for", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) => (asked.method === "DELETE" ? "" : series))
  );
  const deleted = await run(
    call(deleteEvent, { id: "yoga1", send_updates: "none" })
  );
  assert.ok(deleted._tag === "Success");
  assert.deepEqual(deleted.success, { deleted: "yoga1" });
  const moved = await run(
    call(moveEvent, { destination: "team@example.org", id: "yoga1" })
  );
  assert.ok(moved._tag === "Success");
  assert.equal(moved.success.calendar_id, "team@example.org");
  const imported = await run(
    call(importEvent, {
      end: "2026-12-11",
      ical_uid: "trip-7@example.com",
      start: "2026-12-10",
      summary: "Trip",
    })
  );
  assert.ok(imported._tag === "Success");
  const added = await run(
    call(quickAdd, { text: "Lunch with Ada tomorrow 12:30" })
  );
  assert.ok(added._tag === "Success");
  assert.deepEqual(
    sent.map((each) => [each.method, each.path, each.query]),
    [
      [
        "DELETE",
        "/calendar/v3/calendars/primary/events/yoga1",
        { sendUpdates: "none" },
      ],
      [
        "POST",
        "/calendar/v3/calendars/primary/events/yoga1/move",
        { destination: "team@example.org" },
      ],
      ["POST", "/calendar/v3/calendars/primary/events/import", undefined],
      [
        "POST",
        "/calendar/v3/calendars/primary/events/quickAdd",
        { text: "Lunch with Ada tomorrow 12:30" },
      ],
    ]
  );
  assert.deepEqual(at(sent[2]?.body, "iCalUID"), "trip-7@example.com");
  assert.deepEqual(at(sent[2]?.body, "start"), { date: "2026-12-10" });
});

await test("a destination that is not a calendar id never reaches Google", async () => {
  const { run, sent } = withConnect(
    functions(),
    google(() => series)
  );
  const result = await run(
    call(moveEvent, { destination: "../x", id: "yoga1" })
  );
  assert.ok(result._tag === "Failure");
  assert.deepEqual(sent, []);
});
