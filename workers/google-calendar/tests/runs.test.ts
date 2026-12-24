// What runs without asking, and what of it is left to a function that asks: nothing is changed
// then, and the failure names that function.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  AsksFirst,
  createEvent,
  createFocusTime,
  deleteEvent,
  duplicateEvent,
  EventCancelled,
  importEvent,
  importIcs,
  moveEvent,
  updateCalendar,
  updateEvent,
  updateListEntry,
} from "../src/contracts.ts";
import { runs } from "./approvals.ts";
import { at, functions, google, withConnect } from "./harness.ts";
import {
  BO,
  CALENDAR,
  GARDEN_ID,
  GONE_DATE,
  INVITED,
  MET,
  MINE_ALONE,
  MOVED_DATE,
  OWN,
  PUBLIC,
  SERIES,
  SHARED,
  TEAM_ID,
  there,
} from "./there.ts";

const when = { end: "2026-12-09T11:00:00Z", start: "2026-12-09T10:00:00Z" };
const plain = { ...when, summary: "Plants" };
const DESTINATION = GARDEN_ID;
const OWN_OTHER = TEAM_ID;

/** A call that was left to one that asks: which, why, and that nothing was changed. */
const left = async (ran: ReturnType<typeof runs>) => {
  const { changes, failure } = await ran;
  assert.deepEqual(changes, []);
  assert.ok(failure instanceof AsksFirst, JSON.stringify(failure));
  return `${failure.function_id.replace("google-calendar::", "")} ${failure.reason}`;
};

const cases: readonly (readonly [
  string,
  () => ReturnType<typeof runs>,
  string,
])[] = [
  [
    "an event with guests",
    async () =>
      await runs(
        createEvent,
        { ...plain, attendees: ["bo@example.com"] },
        there()
      ),
    "events::create-any guests",
  ],
  [
    "an event with optional guests",
    async () =>
      await runs(
        createEvent,
        { ...plain, optional_attendees: ["bo@example.com"] },
        there()
      ),
    "events::create-any guests",
  ],
  [
    "an event everyone who sees the calendar reads",
    async () =>
      await runs(createEvent, { ...plain, visibility: "public" }, there()),
    "events::create-any public_event",
  ],
  [
    "an event in a public calendar",
    async () => await runs(createEvent, plain, there({ rules: PUBLIC })),
    "events::create-any public_calendar",
  ],
  [
    "adding guests",
    async () =>
      await runs(
        updateEvent,
        { attendees: ["bo@example.com"], id: "e1" },
        there()
      ),
    "events::update-any guests",
  ],
  [
    "changing an event with guests",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", summary: "x" },
        there({ event: MET })
      ),
    "events::update-any guests",
  ],
  [
    "changing someone else's event",
    async () =>
      await runs(
        updateEvent,
        { busy: false, id: "e1" },
        there({ event: INVITED })
      ),
    "events::update-any guests",
  ],
  [
    "changing an event whose guests Google leaves out",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", summary: "x" },
        there({ event: { ...OWN, attendeesOmitted: true } })
      ),
    "events::update-any guests",
  ],
  [
    "changing an event that does not say whose it is",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", summary: "x" },
        there({ event: { ...OWN, organizer: {} } })
      ),
    "events::update-any guests",
  ],
  [
    "changing a series with a guest on one date",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", summary: "x" },
        there({ dates: [{ ...MOVED_DATE, attendees: [BO] }], event: SERIES })
      ),
    "events::update-any guests",
  ],
  [
    "moving a series with a date changed on its own",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", ...when },
        there({ dates: [MOVED_DATE], event: SERIES })
      ),
    "events::update-any series",
  ],
  [
    "other dates for a series with one deleted",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", recurrence: ["RRULE:FREQ=DAILY"] },
        there({ dates: [GONE_DATE], event: SERIES })
      ),
    "events::update-any series",
  ],
  [
    "showing an event's details to more people",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", visibility: "default" },
        there({ event: { ...OWN, visibility: "private" } })
      ),
    "events::update-any public_event",
  ],
  [
    "changing who sees one date, which changes the series",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", visibility: "private" },
        there({ event: MOVED_DATE, rules: MINE_ALONE })
      ),
    "events::update-any series",
  ],
  [
    "new times for an event that declines invitations",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", ...when },
        there({
          event: {
            ...OWN,
            eventType: "focusTime",
            focusTimeProperties: {
              autoDeclineMode: "declineOnlyNewConflictingInvitations",
            },
          },
        })
      ),
    "events::update-any declines",
  ],
  [
    "moving out of office to another day",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", ...when },
        there({ event: { ...OWN, eventType: "outOfOffice" } })
      ),
    "events::update-any status",
  ],
  [
    "changing where the person works",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", summary: "x" },
        there({ event: { ...OWN, eventType: "workingLocation" } })
      ),
    "events::update-any status",
  ],
  [
    "changing an event of a public calendar",
    async () =>
      await runs(
        updateEvent,
        { id: "e1", summary: "x" },
        there({ rules: PUBLIC })
      ),
    "events::update-any public_calendar",
  ],
  [
    "deleting an event with guests",
    async () => await runs(deleteEvent, { id: "e1" }, there({ event: MET })),
    "events::delete-any guests",
  ],
  [
    "deleting an invitation",
    async () =>
      await runs(deleteEvent, { id: "e1" }, there({ event: INVITED })),
    "events::delete-any guests",
  ],
  [
    "deleting a series with a date changed on its own",
    async () =>
      await runs(
        deleteEvent,
        { id: "e1" },
        there({ dates: [MOVED_DATE], event: SERIES })
      ),
    "events::delete-any series",
  ],
  [
    "deleting out of office",
    async () =>
      await runs(
        deleteEvent,
        { id: "e1" },
        there({ event: { ...OWN, eventType: "outOfOffice" } })
      ),
    "events::delete-any status",
  ],
  [
    "deleting where the person works",
    async () =>
      await runs(
        deleteEvent,
        { id: "e1" },
        there({ event: { ...OWN, eventType: "workingLocation" } })
      ),
    "events::delete-any status",
  ],
  [
    "deleting a birthday that does not say whose it is",
    async () =>
      await runs(
        deleteEvent,
        { id: "e1" },
        there({ event: { ...OWN, eventType: "birthday" } })
      ),
    "events::delete-any not_made_again",
  ],
  [
    "deleting an event Google made from a mail",
    async () =>
      await runs(
        deleteEvent,
        { id: "e1" },
        there({ event: { ...OWN, eventType: "fromGmail" } })
      ),
    "events::delete-any not_made_again",
  ],
  [
    "deleting a contact's birthday",
    async () =>
      await runs(
        deleteEvent,
        { id: "e1" },
        there({
          event: {
            ...OWN,
            birthdayProperties: { contact: "people/c1", type: "birthday" },
            eventType: "birthday",
          },
        })
      ),
    "events::delete-any not_made_again",
  ],
  [
    "moving an event with guests",
    async () =>
      await runs(
        moveEvent,
        { destination: DESTINATION, id: "e1" },
        there({ event: MET, rules: MINE_ALONE })
      ),
    "events::move-any guests",
  ],
  [
    "moving a series with a date changed on its own",
    async () =>
      await runs(
        moveEvent,
        { destination: DESTINATION, id: "e1" },
        there({ dates: [MOVED_DATE], event: SERIES, rules: MINE_ALONE })
      ),
    "events::move-any series",
  ],
  [
    "moving an event where others see it",
    async () =>
      await runs(moveEvent, { destination: DESTINATION, id: "e1" }, there()),
    "events::move-any other_calendar",
  ],
  [
    "copying an event with guests",
    async () => await runs(duplicateEvent, { id: "e1" }, there({ event: MET })),
    "events::duplicate-any guests",
  ],
  [
    "copying an event everyone who sees the calendar reads",
    async () =>
      await runs(
        duplicateEvent,
        { id: "e1" },
        there({ event: { ...OWN, visibility: "public" } })
      ),
    "events::duplicate-any public_event",
  ],
  [
    "copying an event where others see it",
    async () =>
      await runs(
        duplicateEvent,
        { destination: DESTINATION, id: "e1" },
        there()
      ),
    "events::duplicate-any other_calendar",
  ],
  [
    "copying an event within a public calendar",
    async () =>
      await runs(duplicateEvent, { id: "e1" }, there({ rules: PUBLIC })),
    "events::duplicate-any public_calendar",
  ],
  [
    "importing an event with guests",
    async () =>
      await runs(
        importEvent,
        { ...plain, attendees: ["bo@example.com"], ical_uid: "u1" },
        there()
      ),
    "events::create-any guests",
  ],
  [
    "importing into a public calendar",
    async () =>
      await runs(
        importEvent,
        { ...plain, ical_uid: "u1" },
        there({ rules: PUBLIC })
      ),
    "events::create-any public_calendar",
  ],
  [
    "importing a file into a public calendar",
    async () =>
      await runs(
        importIcs,
        { ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR" },
        there({ rules: PUBLIC })
      ),
    "events::create-any public_calendar",
  ],
  [
    "focus time that declines invitations",
    async () =>
      await runs(createFocusTime, { ...when, auto_decline: "new" }, there()),
    "focus-time::create-declining declines",
  ],
  [
    "focus time in a public calendar",
    async () => await runs(createFocusTime, when, there({ rules: PUBLIC })),
    "focus-time::create-declining public_calendar",
  ],
  [
    "leaving a label out",
    async () =>
      await runs(
        updateCalendar,
        { calendar_id: TEAM_ID, event_labels: [] },
        there()
      ),
    "calendars::update-any labels",
  ],
  [
    "working hours",
    async () =>
      await runs(
        updateCalendar,
        {
          calendar_id: TEAM_ID,
          working_hours: { enabled: false, times: [] },
        },
        there()
      ),
    "calendars::update-any working_hours",
  ],
  [
    "renaming a public calendar",
    async () =>
      await runs(
        updateCalendar,
        { calendar_id: TEAM_ID, summary: "x" },
        there({ rules: PUBLIC })
      ),
    "calendars::update-any public_calendar",
  ],
];

for (const [name, ran, expected] of cases) {
  test(`${name} is left to a function that asks, and changes nothing`, async () => {
    assert.equal(await left(ran()), expected);
  });
}

test("the failure says how many guests there are, and nobody's address, title or calendar", async () => {
  const { failure } = await runs(
    updateEvent,
    { calendar_id: TEAM_ID, id: "e1", summary: "New title" },
    there({ event: MET })
  );
  assert.ok(failure instanceof AsksFirst);
  assert.equal(failure.guests_now, 2);
  assert.doesNotMatch(
    `${failure.message} ${JSON.stringify(failure)}`,
    /example|Plants|New title|gloves/u
  );
});

test("a calendar whose sharing Google does not let the account read counts as public", async () => {
  const { run, sent } = withConnect(functions(), (asked) =>
    asked.path.endsWith("/acl")
      ? { body: { error: { code: 403 } }, status: 403 }
      : google(there())(asked)
  );
  const result = await run(call(createEvent, plain));
  assert.ok(result._tag === "Failure" && result.failure instanceof AsksFirst);
  assert.equal(result.failure.reason, "public_calendar");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

test("a sharing rule on a later page counts too", async () => {
  const [mine, everyone] = PUBLIC;
  const { changes, failure } = await runs(createEvent, plain, (asked) => {
    if (!asked.path.endsWith("/acl")) {
      return there()(asked);
    }
    return asked.query?.pageToken === undefined
      ? { items: [mine ?? null], nextPageToken: "p2" }
      : { items: [everyone ?? null] };
  });
  assert.deepEqual(changes, []);
  assert.ok(failure instanceof AsksFirst);
});

test("an event nobody else is on is changed in a shared calendar, and hands back what it replaced", async () => {
  const event = {
    ...OWN,
    attachments: [{ fileUrl: "https://drive.google.com/open?id=f1" }],
    colorId: "3",
    reminders: {
      overrides: [{ method: "popup", minutes: 5 }],
      useDefault: false,
    },
    visibility: "default",
  };
  const { changes, result } = await runs(
    updateEvent,
    {
      attachments: [],
      busy: false,
      color_id: "5",
      description: "",
      id: "e1",
      location: "Garden",
      reminders: null,
      summary: "Pots",
      visibility: "default",
      ...when,
    },
    there({ event, rules: SHARED })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, {
    attachments: [{ file_url: "https://drive.google.com/open?id=f1" }],
    busy: true,
    color_id: "3",
    description: "Bring gloves",
    end: "2026-12-09T11:00:00-06:00",
    location: "",
    reminders: [{ method: "popup", minutes: 5 }],
    start: "2026-12-09T10:00:00-06:00",
    summary: "Plants",
    end_time_zone: "America/Chicago",
    time_zone: "America/Chicago",
    visibility: "default",
  });
  assert.equal(changes[0]?.query?.sendUpdates, "none");
  assert.deepEqual(at(changes[0]?.body, "reminders"), { useDefault: true });
});

const FLIGHT = {
  ...OWN,
  end: { dateTime: "2026-12-09T23:00:00+01:00", timeZone: "Europe/Paris" },
};

test("the zone of each end comes back, and gives both ends theirs again", async () => {
  const { changes, result } = await runs(
    updateEvent,
    { id: "e1", time_zone: "Asia/Tokyo" },
    there({ event: FLIGHT })
  );
  assert.deepEqual(at(changes[0]?.body, "start"), { timeZone: "Asia/Tokyo" });
  assert.deepEqual(at(changes[0]?.body, "end"), { timeZone: "Asia/Tokyo" });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { before = {} } = result.success;
  assert.deepEqual(before, {
    end: "2026-12-09T23:00:00+01:00",
    end_time_zone: "Europe/Paris",
    start: "2026-12-09T10:00:00-06:00",
    time_zone: "America/Chicago",
  });
  const back = await runs(
    updateEvent,
    { id: "e1", ...before, attachments: [], reminders: null },
    there({ event: FLIGHT })
  );
  assert.deepEqual(at(back.changes[0]?.body, "end"), {
    date: null,
    dateTime: "2026-12-09T23:00:00+01:00",
    timeZone: "Europe/Paris",
  });
  assert.deepEqual(at(back.changes[0]?.body, "start"), {
    date: null,
    dateTime: "2026-12-09T10:00:00-06:00",
    timeZone: "America/Chicago",
  });
});

test("a zone the change added comes back as none, and giving that back takes it away", async () => {
  const zoneless = {
    ...OWN,
    end: { dateTime: "2026-12-09T11:00:00-06:00" },
    start: { dateTime: "2026-12-09T10:00:00-06:00" },
  };
  const { changes, result } = await runs(
    updateEvent,
    { id: "e1", recurrence: ["RRULE:FREQ=DAILY"] },
    there({ event: zoneless })
  );
  assert.deepEqual(at(changes[0]?.body, "end"), {
    timeZone: "America/Chicago",
  });
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, {
    end: "2026-12-09T11:00:00-06:00",
    end_time_zone: null,
    recurrence: [],
    start: "2026-12-09T10:00:00-06:00",
    time_zone: null,
  });
  const back = await runs(
    updateEvent,
    {
      end: "2026-12-09T11:00:00-06:00",
      end_time_zone: null,
      id: "e1",
      recurrence: [],
      start: "2026-12-09T10:00:00-06:00",
      time_zone: null,
    },
    there({ event: zoneless })
  );
  assert.equal(at(back.changes[0]?.body, "start", "timeZone"), null);
  assert.equal(at(back.changes[0]?.body, "end", "timeZone"), null);
});

test("a label takes the place of a colour, and what came back as before gives each back", async () => {
  for (const [event, input, before] of [
    [{ colorId: "3" }, { label_id: "l1" }, { color_id: "3", label_id: "" }],
    [
      { eventLabelId: "l1" },
      { color_id: "5" },
      { color_id: "", label_id: "l1" },
    ],
    [{}, { color_id: "5" }, { color_id: "" }],
    [{}, { label_id: "l1" }, { label_id: "" }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one event after the other.
    const { result } = await runs(
      updateEvent,
      { id: "e1", ...input },
      there({ event: { ...OWN, ...event } })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success.before, before);
  }
});

test("the colour and label of any event run, in a public calendar and out of office too", async () => {
  for (const event of [OWN, MET, { ...OWN, eventType: "outOfOffice" }]) {
    // oxlint-disable-next-line no-await-in-loop -- one event after the other.
    const { changes } = await runs(
      updateEvent,
      { color_id: "5", id: "e1" },
      there({ event, rules: PUBLIC })
    );
    assert.equal(changes.length, 1);
  }
});

test("what came back as before puts the event back", async () => {
  const { result } = await runs(
    updateEvent,
    { id: "e1", recurrence: [], ...when },
    there({ event: SERIES })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before?.recurrence, SERIES.recurrence);
  const { changes } = await runs(
    updateEvent,
    { id: "e1", recurrence: SERIES.recurrence, start: OWN.start.dateTime },
    there()
  );
  assert.deepEqual(at(changes[0]?.body, "recurrence"), SERIES.recurrence);
});

test("the account's own reminders, colour and label change on any event, mailing nobody", async () => {
  for (const event of [MET, INVITED]) {
    // oxlint-disable-next-line no-await-in-loop -- one event after the other.
    const { changes, result } = await runs(
      updateEvent,
      {
        color_id: "5",
        id: "e1",
        reminders: [{ method: "email", minutes: 60 }],
      },
      there({ event, rules: PUBLIC })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(changes[0]?.query?.sendUpdates, "none");
    assert.deepEqual(Object.keys(result.success.before ?? {}).toSorted(), [
      "color_id",
      "reminders",
    ]);
  }
});

test("an event nobody else is on is deleted, a whole series too", async () => {
  for (const event of [
    OWN,
    SERIES,
    {
      ...OWN,
      birthdayProperties: { type: "birthday" },
      eventType: "birthday",
    },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one event after the other.
    const { changes, result } = await runs(
      deleteEvent,
      { id: "e1" },
      there({ event })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(
      changes.map(({ method, query }) => [method, query]),
      [["DELETE", { sendUpdates: "none" }]]
    );
  }
});

test("an event that is deleted already is neither changed, moved nor deleted", async () => {
  const gone = there({ event: { ...OWN, status: "cancelled" } });
  const results = await Promise.all([
    runs(updateEvent, { id: "e1", summary: "x" }, gone),
    runs(deleteEvent, { id: "e1" }, gone),
    runs(moveEvent, { destination: DESTINATION, id: "e1" }, gone),
  ]);
  for (const { changes, failure } of results) {
    assert.ok(failure instanceof EventCancelled);
    assert.deepEqual(changes, []);
  }
});

test("an event moves between calendars nobody else has access to", async () => {
  const answer = there({ event: { ...OWN, eventLabelId: "l1" } });
  // A calendar beside the account's own can name itself.
  const itself = {
    id: "x",
    role: "owner",
    scope: { type: "user", value: OWN_OTHER },
  };
  const { changes, result } = await runs(
    moveEvent,
    { destination: OWN_OTHER, id: "e1" },
    (asked) => {
      if (!asked.path.endsWith("/acl")) {
        return answer(asked);
      }
      return {
        items: asked.path.includes("primary")
          ? MINE_ALONE
          : [...MINE_ALONE, itself],
      };
    }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, { label_id: "l1" });
  assert.deepEqual(changes[0]?.query, {
    destination: OWN_OTHER,
    sendUpdates: "none",
  });
});

test("somebody else's primary calendar is theirs, though its address is the calendar's", async () => {
  const theirs = "bo@example.com";
  const { changes, failure } = await runs(
    moveEvent,
    { destination: theirs, id: "e1" },
    there({
      rules: [
        { id: "b", role: "owner", scope: { type: "user", value: theirs } },
        {
          id: "a",
          role: "writer",
          scope: { type: "user", value: "ada@example.com" },
        },
      ],
    })
  );
  assert.ok(failure instanceof AsksFirst);
  assert.equal(failure.reason, "other_calendar");
  assert.deepEqual(changes, []);
});

test("the account's own calendar by its address is nobody else's", async () => {
  const { result } = await runs(
    moveEvent,
    { destination: "ada@example.com", id: "e1" },
    there({ rules: MINE_ALONE })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
});

test("an empty guest list makes an event without guests", async () => {
  const { changes, result } = await runs(
    createEvent,
    { ...plain, attendees: [] },
    there()
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(at(changes[0]?.body, "attendees"), undefined);
});

test("a rule for a group, a domain or everyone means others have access", async () => {
  for (const type of ["group", "domain", "default"]) {
    const rules = [{ id: type, role: "reader", scope: { type } }];
    // oxlint-disable-next-line no-await-in-loop -- one rule after the other.
    const { failure } = await runs(
      moveEvent,
      { destination: DESTINATION, id: "e1" },
      there({ rules })
    );
    assert.ok(failure instanceof AsksFirst, type);
  }
});

test("a deleted event nobody else was on is copied as a new one", async () => {
  const { changes, result } = await runs(
    duplicateEvent,
    { id: "e1" },
    there({ answers: OWN, event: { ...OWN, status: "cancelled" } })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(at(changes[0]?.body, "summary"), "Plants");
  assert.equal(at(changes[0]?.body, "attendees"), undefined);
});

test("a calendar's name and a new label change, and hand back what they replaced", async () => {
  const labels = [
    { color: "#ff0000", id: "l1", name: "Client" },
    { color: "#00ff00", id: "l2" },
  ];
  const { changes, result } = await runs(
    updateCalendar,
    {
      calendar_id: TEAM_ID,
      event_labels: [...labels, { color: "#0000ff", name: "New" }],
      location: "Chicago",
      summary: "Ours",
    },
    there({ answers: CALENDAR })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(changes.length, 1);
  assert.deepEqual(result.success.before, {
    event_labels: labels,
    location: "",
    summary: "Team",
  });
});

test("a label kept by its id alone goes back to Google as it is, and one nobody has asks", async () => {
  const { changes } = await runs(
    updateCalendar,
    {
      calendar_id: TEAM_ID,
      event_labels: [
        { id: "l1" },
        { color: "#0000ff", id: "l2", name: "Trip" },
      ],
    },
    there({ answers: CALENDAR })
  );
  assert.deepEqual(at(changes[0]?.body, "labelProperties", "eventLabels"), [
    { backgroundColor: "#ff0000", id: "l1", name: "Client" },
    { backgroundColor: "#0000ff", id: "l2", name: "Trip" },
  ]);
  assert.equal(
    await left(
      runs(
        updateCalendar,
        {
          calendar_id: TEAM_ID,
          event_labels: [{ id: "l1" }, { id: "l2" }, { id: "l9" }],
        },
        there()
      )
    ),
    "calendars::update-any labels"
  );
});

test("a calendar Google gives no zone for says so when it gets one", async () => {
  const { timeZone: _zone, ...zoneless } = CALENDAR;
  const { result } = await runs(
    updateCalendar,
    { calendar_id: TEAM_ID, time_zone: "Asia/Tokyo" },
    there({ answers: CALENDAR, calendar: zoneless })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, { time_zone: null });
  const { changes } = await runs(
    updateCalendar,
    { calendar_id: TEAM_ID, time_zone: null },
    there({ answers: CALENDAR })
  );
  assert.equal(at(changes[0]?.body, "timeZone"), null);
});

test("a day or a time that does not exist is refused, and nothing is made", async () => {
  for (const end of [
    "2026-13-01",
    "2026-02-30",
    "2026-12-09T25:00",
    "2026-12-09T11:00:00+99:00",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one time after the other.
    const { changes, failure } = await runs(
      createEvent,
      { end, start: "2026-02-01", summary: "Plants" },
      there()
    );
    assert.match(String(failure?.message), /there is no such day or time/u);
    assert.deepEqual(changes, []);
  }
});

test("a calendar's look in the list hands back the one it replaced", async () => {
  const entry = {
    accessRole: "reader",
    backgroundColor: "#9fe1e7",
    foregroundColor: "#000000",
    id: TEAM_ID,
    summary: "Team",
  };
  const { result } = await runs(
    updateListEntry,
    {
      calendar_id: TEAM_ID,
      color: "#ff0000",
      hidden: true,
      summary_override: "Ours",
    },
    () => entry
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.before, {
    color: "#9fe1e7",
    hidden: false,
    summary_override: "",
    text_color: "#000000",
  });
});
