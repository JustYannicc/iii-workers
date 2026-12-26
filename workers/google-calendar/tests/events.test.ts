// One event at a time against a stand-in for connect: what is sent to Google Calendar and what
// comes back. No engine, no connect, no Google.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  BadTimes,
  createEvent,
  EventCancelled,
  getEvent,
  NotInvited,
  respond,
  ServiceRefused,
} from "../src/contracts.ts";
import { fingerprintOf } from "../src/fingerprint.ts";
import { AS_IT_IS, allowed } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { at, functions, google, withConnect } from "./harness.ts";

// An event as Google documents it
// (https://developers.google.com/workspace/calendar/api/v3/reference/events#resource).
const meeting = {
  attendees: [
    {
      email: "ada@example.com",
      organizer: true,
      responseStatus: "accepted",
    },
    {
      comment: "Will be late",
      displayName: "Bo",
      email: "bo@example.com",
      responseStatus: "needsAction",
      self: true,
    },
  ],
  end: { dateTime: "2026-12-09T11:00:00-06:00", timeZone: "America/Chicago" },
  etag: '"3"',
  hangoutLink: "https://meet.google.com/abc-defg-hij",
  htmlLink: "https://www.google.com/calendar/event?eid=e1",
  id: "e1",
  kind: "calendar#event",
  organizer: { email: "ada@example.com" },
  start: { dateTime: "2026-12-09T10:00:00-06:00", timeZone: "America/Chicago" },
  status: "confirmed",
  summary: "Plants",
};

const { attendees: _guests, ...withoutGuests } = meeting;

test("reading an event shapes it, with the account's own answer and the video link", async () => {
  const { run, sent } = withConnect(functions(), {
    body: meeting,
    status: 200,
  });
  const result = await run(call(getEvent, { account: "work", id: "e1" }));
  assert.deepEqual(sent, [
    {
      account: "work",
      method: "GET",
      path: "/calendar/v3/calendars/primary/events/e1",
      service: "google-calendar",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    attachments: [],
    attendees: [
      {
        email: "ada@example.com",
        name: null,
        optional: false,
        organizer: true,
        response: "accepted",
        self: false,
      },
      {
        email: "bo@example.com",
        name: "Bo",
        optional: false,
        organizer: false,
        response: "needsAction",
        self: true,
      },
    ],
    attendees_omitted: false,
    auto_decline: "none",
    busy: true,
    calendar_id: "primary",
    color_id: null,
    description: null,
    event_type: "default",
    guests_can_invite_others: true,
    guests_can_modify: false,
    guests_can_see_other_guests: true,
    html_link: "https://www.google.com/calendar/event?eid=e1",
    ical_uid: null,
    id: "e1",
    label_id: null,
    links: { description: [], files: [], location: [] },
    location: null,
    meet_link: "https://meet.google.com/abc-defg-hij",
    my_response: "needsAction",
    organizer: "ada@example.com",
    organizer_self: false,
    recurrence: [],
    recurring_event_id: null,
    status: "confirmed",
    summary: "Plants",
    version: fingerprintOf(meeting),
    visibility: "default",
    when: {
      all_day: false,
      end: "2026-12-09T11:00:00-06:00",
      start: "2026-12-09T10:00:00-06:00",
      time_zone: "America/Chicago",
    },
  });
});

test("a calendar id that is an address is encoded into one part of the path", async () => {
  const { run, sent } = withConnect(functions(), {
    body: meeting,
    status: 200,
  });
  await run(
    call(getEvent, {
      // check-public: allow-next-line Google's public holiday calendar, not a person
      calendar_id: "en.usa#holiday@group.v.calendar.google.com",
      id: "e1",
    })
  );
  assert.equal(
    sent[0]?.path,
    // check-public: allow-next-line Google's public holiday calendar, not a person
    "/calendar/v3/calendars/en.usa%23holiday%40group.v.calendar.google.com/events/e1"
  );
});

test("ids that are not ids never become part of the address", async () => {
  const { run, sent } = withConnect(functions(), {
    body: meeting,
    status: 200,
  });
  const results = await Promise.all(
    [
      { id: "../x" },
      { calendar_id: "../x", id: "e1" },
      { calendar_id: "..", id: "e1" },
      { calendar_id: "a/b", id: "e1" },
    ].map(async (input) => await run(call(getEvent, input)))
  );
  assert.ok(results.every((result) => result._tag === "Failure"));
  assert.deepEqual(sent, []);
});

test("a local time is meant in the calendar's time zone, which is asked for first", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.method === "GET"
        ? { items: [], timeZone: "America/Chicago" }
        : { ...withoutGuests, id: "new1" }
    )
  );
  const result = await run(
    call(createEvent, {
      account: "work",
      end: "2026-12-09T11:00",
      meet: true,
      reminders: [{ method: "popup", minutes: 10 }],
      start: "2026-12-09T10:00",
      summary: "Plants",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(sent[0], {
    account: "work",
    method: "GET",
    path: "/calendar/v3/users/me/calendarList/primary",
    query: { fields: "timeZone" },
    service: "google-calendar",
  });
  const create = sent.at(-1);
  assert.equal(create?.method, "POST");
  assert.equal(create?.path, "/calendar/v3/calendars/primary/events");
  assert.deepEqual(create?.query, { conferenceDataVersion: "1" });
  const body = create?.body;
  assert.deepEqual(at(body, "start"), {
    dateTime: "2026-12-09T10:00:00",
    timeZone: "America/Chicago",
  });
  assert.deepEqual(at(body, "end"), {
    dateTime: "2026-12-09T11:00:00",
    timeZone: "America/Chicago",
  });
  assert.equal(at(body, "attendees"), undefined);
  assert.deepEqual(at(body, "reminders"), {
    overrides: [{ method: "popup", minutes: 10 }],
    useDefault: false,
  });
  assert.equal(
    at(
      body,
      "conferenceData",
      "createRequest",
      "conferenceSolutionKey",
      "type"
    ),
    "hangoutsMeet"
  );
  const requestId = at(body, "conferenceData", "createRequest", "requestId");
  assert.ok(typeof requestId === "string" && requestId.length > 0);
  assert.equal(result.success.id, "new1");
});

test("an all-day event sends dates, and a moment with its offset needs no time zone", async () => {
  const { run, sent } = withConnect(
    functions(),
    google(() => ({
      end: { date: "2026-12-11" },
      id: "d1",
      items: [],
      start: { date: "2026-12-09" },
    }))
  );
  const allDay = await run(
    call(createEvent, {
      end: "2026-12-11",
      start: "2026-12-09",
      summary: "Away",
    })
  );
  assert.ok(allDay._tag === "Success");
  assert.deepEqual(allDay.success.when, {
    all_day: true,
    end_date: "2026-12-11",
    start_date: "2026-12-09",
  });
  await run(
    call(createEvent, {
      end: "2026-12-09T10:30:00Z",
      start: "2026-12-09T10:00:00Z",
      summary: "Call",
    })
  );
  assert.deepEqual(
    sent
      .filter(({ method }) => method === "POST")
      .map((each) => [each.method, each.query, at(each.body, "start")]),
    [
      ["POST", {}, { date: "2026-12-09" }],
      ["POST", {}, { dateTime: "2026-12-09T10:00:00Z" }],
    ]
  );
});

test("times that cannot make an event fail before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), {
    body: meeting,
    status: 200,
  });
  const results = await Promise.all(
    [
      ["2026-12-09", "2026-12-09T10:00"],
      ["2026-12-09", "2026-12-09"],
      ["2026-12-09T11:00:00Z", "2026-12-09T10:00:00Z"],
      ["2026-12-09T11:00", "2026-12-09T10:00"],
    ].map(
      async ([start = "", end = ""]) =>
        await run(call(createEvent, { end, start, summary: "x" }))
    )
  );
  assert.ok(
    results.every(
      (result) =>
        result._tag === "Failure" && result.failure instanceof BadTimes
    )
  );
  assert.deepEqual(sent, []);
});

const answering = {
  account: "work",
  calendar_name: "Bo",
  guests_now: 1,
  id: "e1",
  organizer_now: "ada@example.com",
  repeats_now: false,
  start_now: "2026-12-09T10:00:00-06:00",
  version: AS_IT_IS,
  summary_now: "Plants",
};
/** Bo's calendar, with this event in it. */
const withEvent =
  (event: typeof Schema.Json.Type): Route =>
  ({ path }) =>
    path.includes("/events/") ? event : { id: "bo@example.com", summary: "Bo" };

test("answering an invitation patches only the account's own entry and keeps the others", async () => {
  const { changes, result } = await allowed(
    respond,
    { ...answering, response: "accepted", send_updates: "all" },
    (asked) =>
      asked.method === "GET"
        ? withEvent(meeting)(asked)
        : {
            ...meeting,
            attendees: [
              { email: "ada@example.com", responseStatus: "accepted" },
              {
                email: "bo@example.com",
                responseStatus: "accepted",
                self: true,
              },
            ],
          }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.my_response, "accepted");
  assert.equal(result.success.attendees.length, 2);
  assert.deepEqual(changes, [
    {
      account: "work",
      body: {
        attendees: [
          {
            comment: "Will be late",
            displayName: "Bo",
            email: "bo@example.com",
            responseStatus: "accepted",
          },
        ],
        attendeesOmitted: true,
      },
      headers: { "if-match": '"3"' },
      method: "PATCH",
      path: "/calendar/v3/calendars/primary/events/e1",
      query: { sendUpdates: "all" },
      service: "google-calendar",
    },
  ]);
});

test("an event the account is not a guest of has no invitation to answer", async () => {
  const { changes, failure } = await allowed(
    respond,
    { ...answering, response: "declined" },
    withEvent({ ...meeting, attendees: [{ email: "ada@example.com" }] })
  );
  assert.ok(failure instanceof NotInvited);
  assert.deepEqual(changes, []);
});

test("Google's refusal reaches the caller by its status and code, never its message", async () => {
  const { run } = withConnect(functions(), {
    body: {
      error: {
        code: 404,
        message: "Event gone not found",
        status: "NOT_FOUND",
      },
    },
    status: 404,
  });
  const result = await run(call(getEvent, { id: "gone" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.deepEqual(refusedWith(result.failure), {
    code: "NOT_FOUND",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("Event gone"));
});

test("an event its organizer deleted reads as cancelled, without times, and cannot be answered", async () => {
  // https://developers.google.com/workspace/calendar/api/v3/reference/events#status: a deleted
  // event is only guaranteed its id.
  const { run, sent } = withConnect(functions(), {
    body: { id: "e1", kind: "calendar#event", status: "cancelled" },
    status: 200,
  });
  const read = await run(call(getEvent, { id: "e1" }));
  assert.ok(read._tag === "Success", JSON.stringify(read));
  assert.equal(read.success.status, "cancelled");
  assert.equal(read.success.when, null);
  assert.ok(sent.every((each) => each.method === "GET"));
  const { changes, failure } = await allowed(
    respond,
    { ...answering, response: "accepted" },
    withEvent({ id: "e1", status: "cancelled" })
  );
  assert.ok(failure instanceof EventCancelled);
  assert.deepEqual(changes, []);
});

test("a create with its own id sends it, so a retry is refused rather than made twice", async () => {
  // The meeting, and a list of nobody the calendar is shared with.
  const { run, sent } = withConnect(functions(), {
    body: { ...meeting, items: [] },
    status: 200,
  });
  const result = await run(
    call(createEvent, {
      end: "2026-12-09T10:30:00Z",
      id: "plants20261209",
      start: "2026-12-09T10:00:00Z",
      summary: "Plants",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(at(sent.at(-1)?.body, "id"), "plants20261209");
  const before = sent.length;
  const refused = await run(
    call(createEvent, {
      end: "2026-12-09T10:30:00Z",
      id: "Not_Base32",
      start: "2026-12-09T10:00:00Z",
      summary: "Plants",
    })
  );
  assert.ok(refused._tag === "Failure");
  assert.equal(sent.length, before);
});
