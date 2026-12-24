// What a person does in Google Calendar beyond reading and answering: an event's colour, privacy,
// guests' rights and attachments; out of office, focus time and working location; working hours
// and labels; and the gaps that refuse with their planned route.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  BadTimes,
  createBirthday,
  createAnyEvent,
  createFocusTime,
  createOutOfOffice,
  listEvents,
  changeOwner,
  createAppointmentSchedule,
  createTask,
  emailGuests,
  listRooms,
  listTasks,
  NeedsAnotherRoute,
  printCalendar,
  proposeTime,
  restoreEvent,
  secretAddress,
  subscribeUrl,
  setWorkingLocation,
  stopChannel,
  updateAnyCalendar,
  updateEvent,
  updateListEntry,
  updateSetting,
  watchAcl,
  watchCalendarList,
  watchEvents,
  watchSettings,
} from "../src/contracts.ts";
import { allowed, runs } from "./approvals.ts";
import type { Route } from "./approvals.ts";
import { at, functions, google, withConnect } from "./harness.ts";

// https://developers.google.com/workspace/calendar/api/v3/reference/events#resource
const allDay = {
  end: { date: "2026-12-10" },
  iCalUID: "offsite@example.com",
  id: "d1",
  organizer: { email: "ada@example.com", self: true },
  start: { date: "2026-12-09" },
  status: "confirmed",
  summary: "Offsite",
};
const zoneless = {
  end: { dateTime: "2026-12-09T11:00:00Z" },
  hangoutLink: "https://meet.google.com/abc-defg-hij",
  id: "t1",
  organizer: { email: "ada@example.com", self: true },
  start: { dateTime: "2026-12-09T10:00:00Z" },
  status: "confirmed",
  summary: "Call",
};

/** Google with this event, in a calendar shared with nobody. */
const having =
  (event: typeof Schema.Json.Type): Route =>
  ({ path }) => {
    if (path.endsWith("/acl")) {
      return { items: [] };
    }
    return path.includes("calendarList")
      ? { timeZone: "America/Chicago" }
      : event;
  };

test("an event's colour, label, privacy, guests' rights, optional guests and attachments", async () => {
  const { changes, result } = await allowed(
    createAnyEvent,
    {
      attachments: [
        { file_url: "https://drive.google.com/open?id=f1", title: "Agenda" },
      ],
      calendar_name: "Team",
      color_id: "5",
      end: "2026-12-09T11:00:00Z",
      label_id: "l1",
      public_calendar: false,
      start: "2026-12-09T10:00:00Z",
      summary: "Call",
      visibility: "private",
    },
    having({ ...zoneless, summary: "Team" })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // The line says every field, so the guests and what they may do take a call of their own.
  const met = await allowed(
    createAnyEvent,
    {
      attendees: ["ada@example.com"],
      calendar_name: "Team",
      end: "2026-12-09T11:00:00Z",
      guests_can_modify: true,
      guests_can_see_other_guests: false,
      optional_attendees: ["bo@example.com"],
      public_calendar: false,
      start: "2026-12-09T10:00:00Z",
      summary: "Call",
    },
    having({ ...zoneless, summary: "Team" })
  );
  const [meeting] = met.changes;
  const [create] = changes;
  assert.deepEqual(create?.query, {
    eventLabelVersion: "1",
    sendUpdates: "externalOnly",
    supportsAttachments: "true",
  });
  assert.deepEqual(at(meeting?.body, "attendees"), [
    { email: "ada@example.com" },
    { email: "bo@example.com", optional: true },
  ]);
  assert.deepEqual(at(create?.body, "attachments"), [
    { fileUrl: "https://drive.google.com/open?id=f1", title: "Agenda" },
  ]);
  for (const [field, value] of [
    ["colorId", "5"],
    ["eventLabelId", "l1"],
    ["visibility", "private"],
  ] as const) {
    assert.equal(at(create?.body, field), value, field);
  }
  assert.equal(at(meeting?.body, "guestsCanModify"), true);
  assert.equal(at(meeting?.body, "guestsCanSeeOtherGuests"), false);
});

test("an all-day event made timed clears its date, and the other way round", async () => {
  const { run, sent } = withConnect(functions(), google(having(allDay)));
  await run(
    call(updateEvent, {
      end: "2026-12-09T11:00:00Z",
      id: "d1",
      start: "2026-12-09T10:00:00Z",
    })
  );
  await run(
    call(updateEvent, { end: "2026-12-10", id: "t1", start: "2026-12-09" })
  );
  const patches = sent.filter((each) => each.method === "PATCH");
  assert.deepEqual(at(patches[0]?.body, "start"), {
    date: null,
    dateTime: "2026-12-09T10:00:00Z",
  });
  assert.deepEqual(at(patches[1]?.body, "start"), {
    date: "2026-12-09",
    dateTime: null,
    timeZone: null,
  });
});

test("whole days take no zone by itself, and times with a zone each in their place", async () => {
  const { run, sent } = withConnect(functions(), google(having(allDay)));
  const refused = await run(
    call(updateEvent, { end_time_zone: "Europe/Paris", id: "d1" })
  );
  assert.ok(refused._tag === "Failure" && refused.failure instanceof BadTimes);
  assert.ok(sent.every(({ method }) => method === "GET"));
  await run(
    call(updateEvent, {
      end: "2026-12-09T23:00",
      end_time_zone: "Europe/Paris",
      id: "d1",
      start: "2026-12-09T10:00",
      time_zone: "America/Chicago",
    })
  );
  assert.deepEqual(at(sent.at(-1)?.body, "end"), {
    date: null,
    dateTime: "2026-12-09T23:00:00",
    timeZone: "Europe/Paris",
  });
  assert.equal(at(sent.at(-1)?.body, "start", "timeZone"), "America/Chicago");
});

test("a time zone alone sets the event's zone, and a repeat added to a zoneless event asks for the calendar's", async () => {
  const { run, sent } = withConnect(functions(), google(having(zoneless)));
  await run(call(updateEvent, { id: "t1", time_zone: "Asia/Tokyo" }));
  assert.deepEqual(at(sent.at(-1)?.body, "start"), { timeZone: "Asia/Tokyo" });
  assert.deepEqual(at(sent.at(-1)?.body, "end"), { timeZone: "Asia/Tokyo" });
  await run(
    call(updateEvent, {
      id: "t1",
      meet: true,
      recurrence: ["RRULE:FREQ=DAILY;COUNT=3"],
    })
  );
  const patch = sent.at(-1);
  assert.equal(patch?.method, "PATCH");
  assert.deepEqual(at(patch?.body, "start"), { timeZone: "America/Chicago" });
  // It already has a Meet link: no new one, so the guests' link stays.
  assert.equal(at(patch?.body, "conferenceData"), undefined);
  assert.equal(patch?.query?.conferenceDataVersion, undefined);
});

test("a calendar's events of one kind", async () => {
  const { run, sent } = withConnect(
    functions(),
    google(() => ({ items: [] }))
  );
  await run(call(listEvents, { event_type: "outOfOffice" }));
  assert.equal(sent[0]?.query?.eventTypes, "outOfOffice");
});

test("out of office, focus time and working location go on the primary calendar as their kind", async () => {
  const having_it = having({ ...zoneless, summary: "Ada" });
  const made = [
    await allowed(
      createOutOfOffice,
      {
        auto_decline: "new",
        decline_message: "Away until Monday",
        end: "2026-12-12T00:00:00Z",
        public_calendar: false,
        start: "2026-12-10T00:00:00Z",
      },
      having_it
    ),
    await runs(
      createFocusTime,
      {
        chat_status: "doNotDisturb",
        end: "2026-12-09T12:00:00Z",
        start: "2026-12-09T10:00:00Z",
      },
      having_it
    ),
    await allowed(
      setWorkingLocation,
      {
        end: "2026-12-10",
        label: "Chicago",
        public_calendar: false,
        start: "2026-12-09",
        where: "office",
      },
      having_it
    ),
  ];
  const [away, focus, office] = made.map(({ changes }) => changes[0]);
  assert.deepEqual(at(away?.body, "outOfOfficeProperties"), {
    autoDeclineMode: "declineOnlyNewConflictingInvitations",
    declineMessage: "Away until Monday",
  });
  assert.equal(at(away?.body, "summary"), "Out of office");
  assert.deepEqual(at(focus?.body, "focusTimeProperties"), {
    autoDeclineMode: "declineNone",
    chatStatus: "doNotDisturb",
  });
  assert.deepEqual(at(office?.body, "workingLocationProperties"), {
    officeLocation: { label: "Chicago" },
    type: "officeLocation",
  });
  assert.equal(at(office?.body, "visibility"), "public");
  assert.deepEqual(
    [away, focus, office].map((each) => [
      at(each?.body, "eventType"),
      each?.path,
    ]),
    ["outOfOffice", "focusTime", "workingLocation"].map((kind) => [
      kind,
      "/calendar/v3/calendars/primary/events",
    ])
  );
});

const labelled = {
  id: "ada@example.com",
  labelProperties: {
    eventLabels: [{ backgroundColor: "#ff0000", id: "l1", name: "Client" }],
  },
  workingHours: {
    availableTimes: [
      { dayOfWeek: "monday", periodEnd: 1020, periodStart: 540 },
    ],
    workingHoursEnabled: true,
  },
};

test("working hours and labels on a calendar", async () => {
  const hours = {
    enabled: true,
    times: [{ day: "monday" as const, end_minute: 1020, start_minute: 540 }],
  };
  const { changes, result } = await allowed(
    updateAnyCalendar,
    {
      calendar_id: "ada@example.com",
      calendar_name: "ada@example.com",
      event_labels: [{ color: "#ff0000", id: "l1", name: "Client" }],
      labels_gone: [],
      public_calendar: false,
      working_hours: hours,
    },
    having(labelled)
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.working_hours, hours);
  assert.deepEqual(result.success.event_labels, [
    { color: "#ff0000", id: "l1", name: "Client" },
  ]);
  assert.deepEqual(at(changes[0]?.body, "workingHours"), labelled.workingHours);
});

test("default reminders and what Google emails, on the list", async () => {
  const { changes } = await runs(
    updateListEntry,
    {
      calendar_id: "ada@example.com",
      default_reminders: [{ method: "popup", minutes: 10 }],
      email_notifications: ["agenda", "eventCancellation"],
    },
    () => ({ accessRole: "owner", id: "primary" })
  );
  assert.deepEqual(changes[0]?.body, {
    defaultReminders: [{ method: "popup", minutes: 10 }],
    notificationSettings: {
      notifications: [
        { method: "email", type: "agenda" },
        { method: "email", type: "eventCancellation" },
      ],
    },
  });
});

test("what Google's API does not offer refuses with its reason and route, takes the input it will keep, and sends nothing", async () => {
  const { run, sent } = withConnect(
    functions(),
    google(() => ({}))
  );
  const results = await Promise.all([
    run(call(restoreEvent, { id: "e1" })),
    run(
      call(proposeTime, {
        end: "2026-12-09T11:00",
        id: "e1",
        start: "2026-12-09T10:00",
      })
    ),
    run(call(changeOwner, { id: "e1", new_owner: "bo@example.com" })),
    run(call(emailGuests, { body: "Running late", id: "e1" })),
    run(
      call(createAppointmentSchedule, {
        availability: [{ day: "monday", end_minute: 720, start_minute: 540 }],
        duration_minutes: 30,
        summary: "Office hours",
      })
    ),
    run(call(updateSetting, { id: "weekStart", value: "1" })),
    run(call(subscribeUrl, { url: "webcal://calendar.example.com/team.ics" })),
    run(call(secretAddress, {})),
    run(
      call(printCalendar, {
        from: "2026-12-07T00:00:00Z",
        to: "2026-12-14T00:00:00Z",
        view: "week",
      })
    ),
    run(call(listRooms, { min_capacity: 6 })),
    run(call(listTasks, {})),
    run(call(createTask, { title: "Book flights" })),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute,
      JSON.stringify(result)
    );
    assert.ok(
      result.failure.route.length > 0 && result.failure.reason.length > 0
    );
  }
  // Input the route will refuse is refused now, as invalid input, before the route is asked.
  const wrong = await Promise.all([
    run(call(subscribeUrl, { url: "ftp://calendar.example.com/x" })),
    run(call(emailGuests, { body: "", id: "e1" })),
    run(call(createTask, { title: "" })),
    run(call(changeOwner, { id: "../x", new_owner: "bo@example.com" })),
  ]);
  for (const result of wrong) {
    assert.ok(
      result._tag === "Failure" &&
        "code" in result.failure &&
        result.failure.code === "invalid_input",
      JSON.stringify(result)
    );
  }
  assert.deepEqual(sent, []);
});

test("focus time over whole days is refused: Google takes only times", async () => {
  const { changes, failure } = await runs(
    createFocusTime,
    { end: "2026-12-12", start: "2026-12-10" },
    having(zoneless)
  );
  assert.ok(failure instanceof BadTimes);
  assert.deepEqual(changes, []);
});

test("a birthday is one private, free, yearly whole day; the 29th of February repeats on the last of the month", async () => {
  const { run, sent } = withConnect(
    functions(),
    google(() => allDay)
  );
  await run(
    call(createBirthday, { date: "2028-02-29", summary: "Ada's birthday" })
  );
  assert.deepEqual(sent[0]?.body, {
    birthdayProperties: { type: "birthday" },
    end: { date: "2028-03-01" },
    eventType: "birthday",
    recurrence: ["RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1"],
    start: { date: "2028-02-29" },
    summary: "Ada's birthday",
    transparency: "transparent",
    visibility: "private",
  });
});

test("a repeating all-day event made timed at moments gets the calendar's zone", async () => {
  const repeating = { ...allDay, recurrence: ["RRULE:FREQ=WEEKLY"] };
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.path.endsWith("/events") ? { items: [] } : having(repeating)(asked)
    )
  );
  await run(
    call(updateEvent, {
      end: "2026-12-09T11:00:00Z",
      id: "d1",
      start: "2026-12-09T10:00:00Z",
    })
  );
  assert.deepEqual(at(sent.at(-1)?.body, "start"), {
    date: null,
    dateTime: "2026-12-09T10:00:00Z",
    timeZone: "America/Chicago",
  });
});

test("watching for changes refuses until a public address takes Google's notices, with the input it will keep", async () => {
  const { run, sent } = withConnect(
    functions(),
    google(() => ({}))
  );
  const channel = {
    channel_id: "6f1c0c1e-1d2a-4e9b-9a1f-0c2d3e4f5a6b",
    expires_at: "2026-12-16T00:00:00Z",
    token: "account=work",
  };
  const results = await Promise.all([
    run(
      call(watchEvents, {
        ...channel,
        calendar_id: "team@example.org",
        event_type: "outOfOffice",
      })
    ),
    run(call(watchAcl, channel)),
    run(call(watchCalendarList, channel)),
    run(call(watchSettings, {})),
    run(
      call(stopChannel, { channel_id: channel.channel_id, resource_id: "r-1" })
    ),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsAnotherRoute,
      JSON.stringify(result)
    );
    assert.ok(result.failure.route.includes("tunnel::acquire"));
  }
  const wrong = await Promise.all([
    run(call(stopChannel, { channel_id: "c1", resource_id: "" })),
    run(call(watchAcl, { channel_id: "x".repeat(65) })),
    run(call(watchSettings, { channel_id: "has space" })),
    run(call(watchCalendarList, { token: "t".repeat(257) })),
    run(call(watchEvents, { expires_at: "next week" })),
  ]);
  for (const result of wrong) {
    assert.ok(
      result._tag === "Failure" &&
        "code" in result.failure &&
        result.failure.code === "invalid_input",
      JSON.stringify(result)
    );
  }
  assert.deepEqual(sent, []);
});
