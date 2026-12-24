// The functions that list, change, move, import and delete events, against a stand-in for connect:
// what is sent to Google Calendar and what comes back.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  AlreadyThere,
  createEvent,
  importEvent,
  listEvents,
  listInstances,
  moveEvent,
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
  end: { dateTime: "2026-12-09T18:00:00-06:00", timeZone: "America/Chicago" },
  etag: '"1"',
  iCalUID: "yoga1@example.com",
  id: "yoga1",
  organizer: { email: "ada@example.com", self: true },
  recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"],
  start: { dateTime: "2026-12-09T17:00:00-06:00", timeZone: "America/Chicago" },
  status: "confirmed",
  summary: "Yoga",
};
const occurrence = {
  ...series,
  id: "yoga1_20261216T230000Z",
  recurrence: undefined,
  recurringEventId: "yoga1",
};
const { recurrence: _none, ...single } = occurrence;

test("a calendar's list gives repeating events once with their recurrence, unless asked for each occurrence", async () => {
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

test("a repeating event's occurrences come from its instances", async () => {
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
  assert.equal(result.success.events[0]?.id, "yoga1_20261216T230000Z");
});

test("a repeating event with a moment and no time zone asks the calendar for its zone", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.method === "GET"
        ? { items: [], timeZone: "America/Chicago" }
        : series
    )
  );
  const result = await run(
    call(createEvent, {
      end: "2026-12-09T18:00:00-06:00",
      recurrence: [
        "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3",
        "EXDATE;TZID=America/Chicago:20261223T170000",
      ],
      start: "2026-12-09T17:00:00-06:00",
      summary: "Yoga",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(sent[0]?.path, "/calendar/v3/users/me/calendarList/primary");
  const made = sent.at(-1);
  assert.deepEqual(at(made?.body, "recurrence"), [
    "RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3",
    "EXDATE;TZID=America/Chicago:20261223T170000",
  ]);
  assert.deepEqual(at(made?.body, "start"), {
    dateTime: "2026-12-09T17:00:00-06:00",
    timeZone: "America/Chicago",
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

test("a change sends only the fields given, a Meet link where there is none", async () => {
  const { attendees: _guests, ...alone } = series;
  const { run, sent } = withConnect(
    functions(),
    google(({ path }) =>
      path.endsWith("/acl") || path.endsWith("/events") ? { items: [] } : alone
    )
  );
  const result = await run(
    call(updateEvent, {
      busy: false,
      id: "yoga1",
      meet: true,
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=5"],
      summary: "Yoga, longer",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const patch = sent.at(-1);
  assert.equal(patch?.method, "PATCH");
  assert.deepEqual(patch?.query, {
    conferenceDataVersion: "1",
    sendUpdates: "none",
  });
  assert.equal(at(patch?.body, "attendees"), undefined);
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

const trip = {
  end: "2026-12-11",
  ical_uid: "trip-7@example.com",
  start: "2026-12-10",
  summary: "Trip",
};

test("importing looks for the UID, in the bin too, and then sends the event", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) => (asked.method === "GET" ? { items: [] } : series))
  );
  const imported = await run(call(importEvent, trip));
  assert.ok(imported._tag === "Success", JSON.stringify(imported));
  const [, looked, sentOne] = sent;
  assert.deepEqual(looked?.query, {
    iCalUID: "trip-7@example.com",
    showDeleted: "true",
  });
  assert.equal(sentOne?.path, "/calendar/v3/calendars/primary/events/import");
  assert.deepEqual(at(sentOne?.body, "iCalUID"), "trip-7@example.com");
  assert.deepEqual(at(sentOne?.body, "start"), { date: "2026-12-10" });
});

for (const [status, deleted] of [
  ["confirmed", false],
  ["cancelled", true],
] as const) {
  test(`a UID the calendar has already is not imported over: ${status}`, async () => {
    const { run, sent } = withConnect(
      functions(),
      google(({ path }) => ({
        items: path.endsWith("/acl")
          ? []
          : [{ id: "yoga1_x", recurringEventId: "yoga1", status }],
      }))
    );
    const result = await run(call(importEvent, trip));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof AlreadyThere
    );
    assert.equal(result.failure.event_id, "yoga1");
    assert.equal(result.failure.deleted, deleted);
    assert.ok(sent.every(({ method }) => method === "GET"));
  });
}

test("a destination that is not a calendar id never reaches Google", async () => {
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
