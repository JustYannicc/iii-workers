import "iii-effect/private";
import assert from "node:assert/strict";

import { askedAtEveryStep, toolReply } from "connect/testing";
import { Result, Schema } from "effect";
import { googleBlocked, googleDeclined } from "google-suite/testing/tools";
import { call, defineFunction } from "iii-effect";
import { test } from "vitest";

import {
  agenda,
  freeBusy,
  getCalendar,
  getEvent,
  getListEntry,
  listCalendars,
  listEvents,
  listInstances,
} from "../src/contracts.ts";
import { functions, google, withConnect } from "./harness.ts";
import {
  apiEvent,
  calendar,
  event,
  list,
  one,
  options,
  range,
  team,
  toolEvent,
  world,
} from "./tool-world.ts";

const kinds = [
  "BIRTHDAY",
  "DEFAULT",
  "FOCUS_TIME",
  "FROM_GMAIL",
  "OUT_OF_OFFICE",
  "WORKING_LOCATION",
];

test("get_event and the API give the same event and links, each version taken from its own answer", async () => {
  const { api, run, sent, faults, logs } = world();
  const result = await run(call(getEvent, one));
  const direct = withConnect(
    functions(),
    google(() => apiEvent)
  );
  const other = await direct.run(call(getEvent, one));
  assert.ok(Result.isSuccess(result), String(result));
  assert.ok(Result.isSuccess(other));
  const { version, ...rest } = result.success;
  const { version: apiVersion, ...same } = other.success;
  assert.deepEqual(rest, same);
  assert.match(version, /^[a-f0-9]{32}$/u);
  assert.notEqual(version, apiVersion);
  assert.deepEqual(sent, [
    {
      account: "work",
      tool: "get_event",
      arguments: { calendarId: team, eventId: "e1" },
    },
  ]);
  assert.deepEqual([...api, ...faults], []);
  assert.doesNotMatch(
    JSON.stringify(logs),
    /Practice|example\.com|Guest|Hall/u
  );
});

test("a cancelled event can have just an id, and primary is the tool's default", async () => {
  const { run, api, sent, faults } = world(() =>
    toolReply.answers({ id: "e1", status: "cancelled" })
  );
  const result = await run(call(getEvent, { id: "e1" }));
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.when, null);
  assert.equal(result.success.calendar_id, "primary");
  assert.deepEqual(sent[0]?.arguments, { eventId: "e1" });
  assert.deepEqual([...api, ...faults], []);
});

test("list_events takes the exact range, words, kind, calendar and page, across a clock change", async () => {
  const { run, api, sent, faults } = world(() =>
    toolReply.answers({
      events: [
        {
          ...toolEvent,
          start: { dateTime: "2027-03-28T00:30:00Z", timeZone: "Europe/Paris" },
          end: { dateTime: "2027-03-28T01:30:00Z" },
        },
      ],
      nextPageToken: "next",
    })
  );
  const result = await run(
    call(listEvents, {
      ...list,
      calendar_id: team,
      limit: 10,
      event_type: "focusTime",
      page_token: "again",
      query: "Practice",
      time_zone: "Europe/Paris",
    })
  );
  assert.ok(Result.isSuccess(result), String(result));
  assert.equal(result.success.next_page_token, "next");
  assert.deepEqual(result.success.events[0]?.when, {
    all_day: false,
    start: event.start.dateTime,
    end: event.end.dateTime,
    time_zone: "Europe/Paris",
  });
  assert.equal(result.success.events[0]?.event_type, "focusTime");
  assert.deepEqual(sent, [
    {
      account: "work",
      tool: "list_events",
      arguments: {
        calendarId: team,
        startTime: "2027-03-27T13:00:00",
        endTime: "2027-03-29T14:00:00",
        eventType: ["FOCUS_TIME"],
        fullText: "Practice",
        orderBy: "startTime",
        pageSize: 10,
        pageToken: "again",
        timeZone: "Europe/Paris",
      },
    },
  ]);
  assert.deepEqual([...api, ...faults], []);
});

test("every kind, up to the tool's page size, preserving explicit offsets", async () => {
  const { run, api, sent, faults } = world(() =>
    toolReply.answers({ events: [] })
  );
  const result = await run(
    call(listEvents, {
      ...list,
      from: "2027-03-27T13:00+01:00",
      limit: 2500,
      show_deleted: false,
    })
  );
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(result.success, { events: [], next_page_token: null });
  assert.deepEqual(sent[0]?.arguments, {
    startTime: "2027-03-27T13:00:00+01:00",
    endTime: "2027-03-29T12:00:00Z",
    eventType: kinds,
    orderBy: "startTime",
    pageSize: 250,
  });
  assert.deepEqual([...api, ...faults], []);
});

test("one calendar by address, even on a later page, with only the fields Google gives", async () => {
  const { api, run, sent, faults, lookups } = world();
  const result = await run(
    call(getCalendar, { account: "work", calendar_id: team })
  );
  const direct = await withConnect(
    functions(),
    google(() => calendar)
  ).run(call(getCalendar, { calendar_id: team }));
  assert.ok(Result.isSuccess(result), String(result));
  assert.ok(Result.isSuccess(direct));
  assert.deepEqual(result.success, direct.success);
  assert.deepEqual(sent, [
    { account: "work", tool: "list_calendars", arguments: { pageSize: 250 } },
    {
      account: "work",
      tool: "list_calendars",
      arguments: { pageSize: 250, pageToken: "more" },
    },
  ]);
  assert.deepEqual(lookups, ["work"]);
  assert.deepEqual([...api, ...faults], []);
});

test("an agenda follows pages, sorts all-day events in the calendar's zone and says when cut", async () => {
  const { api, run, sent, faults, lookups } = world(
    ({ arguments: { pageToken } }) =>
      toolReply.answers({
        events:
          pageToken === undefined
            ? [
                {
                  id: "day",
                  start: { date: "2027-03-28" },
                  end: { date: "2027-03-29" },
                },
              ]
            : [
                {
                  id: "late",
                  start: { dateTime: "2027-03-27T23:30:00Z" },
                  end: { dateTime: "2027-03-28T00:00:00Z" },
                },
              ],
        nextPageToken: pageToken === undefined ? "more" : "last",
        timeZone: "Europe/Paris",
      }),
    2
  );
  const result = await run(
    call(agenda, {
      account: "work",
      calendar_ids: [team],
      ...range,
      query: "walk",
    })
  );
  assert.ok(Result.isSuccess(result), String(result));
  assert.equal(result.success.truncated, true);
  assert.deepEqual(
    result.success.events.map(({ id }) => id),
    ["day", "late"]
  );
  assert.deepEqual(result.success.events[0]?.when, {
    all_day: true,
    start_date: "2027-03-28",
    end_date: "2027-03-29",
  });
  const args = {
    calendarId: team,
    eventType: kinds,
    orderBy: "startTime",
    startTime: "2027-03-27T12:00:00Z",
    endTime: "2027-03-29T12:00:00Z",
    fullText: "walk",
  };
  assert.deepEqual(
    sent.map((each) => each.arguments),
    [
      { ...args, pageSize: 2 },
      { ...args, pageSize: 1, pageToken: "more" },
    ]
  );
  assert.deepEqual(lookups, ["work"]);
  assert.deepEqual([...api, ...faults], []);
});

const version = async (fields: typeof event | typeof toolEvent) => {
  const { api, run, faults } = world(() => toolReply.answers(fields));
  const result = await run(call(getEvent, one));
  assert.ok(Result.isSuccess(result));
  assert.deepEqual([...api, ...faults], []);
  return result.success.version;
};

test("a tool version includes unread fields but ignores guest responses and personal reminders", async () => {
  const first = await version(toolEvent);
  const changed = {
    ...toolEvent,
    attendees: toolEvent.attendees.map((guest) => ({
      ...guest,
      responseStatus: "tentative",
    })),
    overrideReminders: [{ method: "email", minutes: 1 }],
    useDefaultReminders: false,
  };
  assert.equal(await version(changed), first);
  const attached = { ...changed, taskId: "assigned" };
  assert.notEqual(await version(attached), first);
});

test("a single occurrence keeps its series, and auto-decline and video use Google's tool names", async () => {
  const { api, run, faults } = world(() =>
    toolReply.answers({
      ...event,
      eventType: "OUT_OF_OFFICE",
      outOfOfficeProperties: {
        autoDeclineMode: "DECLINE_ONLY_NEW_CONFLICTING_INVITATIONS",
      },
      conferenceUrl: "https://example.com/video",
      availability: "AVAILABILITY_BUSY",
    })
  );
  const result = await run(call(getEvent, one));
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.event_type, "outOfOffice");
  assert.equal(result.success.auto_decline, "new");
  assert.equal(result.success.recurring_event_id, "parent");
  assert.equal(result.success.meet_link, "https://example.com/video");
  assert.equal(result.success.busy, true);
  assert.equal(result.success.ical_uid, null);
  assert.equal(result.success.attachments[0]?.mime_type, null);
  assert.deepEqual([...api, ...faults], []);
});

test("each account goes its own way, even when the tool cannot answer one of them", async () => {
  const { api, run, sent, faults, lookups } = world();
  const result = await run(
    call(agenda, { calendar_ids: ["primary"], ...range })
  );
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(
    result.success.events.map(({ account }) => account).toSorted(),
    ["personal", "work"]
  );
  assert.deepEqual(lookups.toSorted(), ["personal", "work"]);
  assert.deepEqual(
    sent.map(({ account }) => account),
    ["work"]
  );
  assert.deepEqual(
    api.map(({ account }) => account),
    ["personal"]
  );
  const calendars = await run(call(listCalendars, {}));
  assert.ok(Result.isSuccess(calendars));
  assert.deepEqual(calendars.success.missed, []);
  assert.deepEqual(
    calendars.success.calendars.map(({ account }) => account),
    ["work"]
  );
  const busy = await run(call(freeBusy, range));
  assert.ok(Result.isSuccess(busy));
  assert.deepEqual(
    busy.success.missed.map(({ account }) => account),
    ["work"]
  );
  assert.equal(busy.success.complete, false);
  const personal = await run(call(freeBusy, { ...range, account: "personal" }));
  assert.ok(Result.isSuccess(personal));
  assert.deepEqual(personal.success.missed, []);
  assert.equal(personal.success.complete, true);
  assert.deepEqual(
    api.map(({ account }) => account),
    ["personal", "personal", "personal", "personal"]
  );
  assert.deepEqual(
    sent.map(({ account }) => account),
    ["work", "work", "work"]
  );
  assert.deepEqual(faults, []);
});

test("a calendar that cannot be read is named among the missed ones", async () => {
  const { api, run, faults } = world(({ arguments: { calendarId } }) =>
    calendarId === team ? googleBlocked : toolReply.answers({ events: [] })
  );
  const result = await run(
    call(agenda, { account: "work", calendar_ids: ["primary", team] })
  );
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(
    result.success.missed_calendars.map(({ calendar_id }) => calendar_id),
    [team]
  );
  assert.deepEqual([...api, ...faults], []);
});

test("a question reaches the caller at every step, including another calendar or account", async () => {
  assert.equal(await askedAtEveryStep(listCalendars, {}, options), 4);
  assert.equal(
    await askedAtEveryStep(getListEntry, { calendar_id: team }, options),
    2
  );
  assert.equal(
    await askedAtEveryStep(agenda, { account: "work", ...range }, options),
    3
  );
  assert.equal(await askedAtEveryStep(getEvent, one, options), 1);
  assert.equal(await askedAtEveryStep(listEvents, list, options), 1);
  assert.equal(
    await askedAtEveryStep(
      getCalendar,
      { account: "work", calendar_id: team },
      options
    ),
    2
  );
  assert.equal(
    await askedAtEveryStep(
      agenda,
      { calendar_ids: ["primary", team] },
      options
    ),
    4
  );
});

test.each([
  ["a person declining", googleDeclined, "person"],
  ["an administrator's block", googleBlocked, "administrator"],
  ["the quota", toolReply.http(429), "limit"],
  ["no answer", toolReply.breaks, "ServiceUnavailable"],
] as const)(
  "%s ends the read without asking the API",
  async (_, reply, why) => {
    const { api, run, sent, faults } = world(() => reply);
    const results = [
      await run(call(getEvent, one)),
      await run(call(listEvents, list)),
      await run(call(getCalendar, { calendar_id: team })),
      await run(call(listCalendars, { account: "work" })),
      await run(call(getListEntry, { calendar_id: team })),
      await run(call(agenda, { account: "work", ...range })),
      await run(call(agenda, { account: "work", calendar_ids: [team] })),
    ];
    for (const result of results) {
      assert.ok(result._tag === "Failure");
      const { failure } = result;
      assert.equal(
        failure._tag === "ToolRefused" ? failure.by : failure._tag,
        why
      );
      assert.doesNotMatch(JSON.stringify(failure), /Google's words/u);
    }
    assert.equal(sent.length, 7);
    assert.deepEqual([...api, ...faults], []);
  }
);

test("unsupported reads are refused before anything is sent", async () => {
  const { api, run, sent } = world();
  const results = [
    await run(call(getCalendar, {})),
    await run(call(getCalendar, { calendar_id: "invalid" })),
    await run(call(getEvent, { ...one, calendar_id: "invalid" })),
    await run(call(listEvents, { ...list, calendar_id: "invalid" })),
    await run(call(listEvents, { ...list, to: range.from })),
    await run(
      call(agenda, { account: "work", calendar_ids: [team, "invalid"] })
    ),
    await run(call(getListEntry, {})),
    await run(call(freeBusy, { account: "work" })),
    await run(call(listInstances, { id: "series", ...range })),
    await run(
      call(agenda, { account: "work", ...range, time_zone: "Invalid/Zone" })
    ),
    await run(call(agenda, { account: "work", calendar_ids: [team], days: 2 })),
    await run(call(listEvents, { ...list, updated_since: range.from })),
    await run(call(listEvents, { ...list, show_deleted: true })),
    await run(call(listEvents, { ...list, ical_uid: "uid" })),
    await run(call(listEvents, { ...list, single_events: false })),
    await run(call(listEvents, { ...range })),
    await run(call(listEvents, { from: range.from, single_events: true })),
    await run(call(listEvents, { to: range.to, single_events: true })),
    await run(call(listEvents, { ...list, time_zone: "No/Such_Zone" })),
    await run(
      call(listEvents, {
        ...list,
        time_zone: "Europe/Paris",
        from: "2027-10-31T00:30Z",
        to: "2027-11-01T00:30Z",
      })
    ),
    await run(
      call(
        defineFunction({
          ...listEvents,
          input: Schema.Record(Schema.String, Schema.Json),
        }),
        { ...list, sync_token: "token" }
      )
    ),
  ];
  for (const result of results) {
    assert.ok(result._tag === "Failure", String(result));
    assert.equal(result.failure._tag, "ServiceRefused", String(result.failure));
  }
  assert.deepEqual([...api, ...sent], []);
});

test("an unreadable answer never looks like an empty list or a real event", async () => {
  const bad = world(() => toolReply.answers({}));
  for (const result of [
    await bad.run(call(listEvents, list)),
    await bad.run(call(getCalendar, { calendar_id: team })),
    await bad.run(call(getListEntry, { calendar_id: team })),
    await bad.run(call(listCalendars, { account: "work" })),
    await bad.run(call(agenda, { account: "work", calendar_ids: [team] })),
  ]) {
    assert.ok(
      result._tag === "Failure" && result.failure._tag === "UnexpectedAnswer"
    );
  }
  assert.deepEqual([...bad.api, ...bad.faults], []);
  await Promise.all(
    [
      { id: "e1", summary: "Practice" },
      { ...event, id: "another" },
      { ...event, start: { date: "2027-02-30" } },
      { ...event, start: { dateTime: "2027-03-28T01:30" } },
      { ...event, attachments: [{ title: "Practice" }] },
    ].map(async (broken) => {
      const { run, api, faults } = world(() => toolReply.answers(broken));
      const result = await run(call(getEvent, one));
      assert.ok(
        Result.isFailure(result) && result.failure._tag === "UnexpectedAnswer",
        String(result)
      );
      assert.doesNotMatch(
        JSON.stringify(result.failure),
        /Practice|example\.com/u
      );
      assert.deepEqual([...api, ...faults], []);
    })
  );
});

test("a series is never passed off as its occurrences", async () => {
  const { run, api, faults } = world(() =>
    toolReply.answers({
      events: [{ ...event, recurrence: ["RRULE:FREQ=DAILY"] }],
    })
  );
  const result = await run(call(listEvents, list));
  assert.ok(
    Result.isFailure(result) && result.failure._tag === "UnexpectedAnswer"
  );
  assert.deepEqual([...api, ...faults], []);
});

test("a calendar missing from the list is never taken to be another calendar", async () => {
  const { api, run, sent, faults } = world();
  const result = await run(
    call(getCalendar, { calendar_id: "missing@example.com" })
  );
  assert.ok(
    Result.isFailure(result) && result.failure._tag === "ServiceRefused"
  );
  assert.equal(sent.length, 2);
  assert.deepEqual([...api, ...faults], []);
});

test("an agenda does not guess a zone for all-day events", async () => {
  const { api, run, faults } = world(() =>
    toolReply.answers({
      events: [
        {
          id: "day",
          start: { date: "2027-03-28" },
          end: { date: "2027-03-29" },
        },
      ],
    })
  );
  const result = await run(
    call(agenda, { account: "work", calendar_ids: [team], ...range })
  );
  assert.ok(
    Result.isFailure(result) && result.failure._tag === "UnexpectedAnswer"
  );
  assert.deepEqual([...api, ...faults], []);
});

test("empty pages stop at the bound, leaving an agenda marked incomplete", async () => {
  const { api, run, sent, faults } = world(() =>
    toolReply.answers({ events: [], nextPageToken: "more" })
  );
  const result = await run(
    call(agenda, { account: "work", calendar_ids: [team] })
  );
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.truncated, true);
  assert.equal(sent.length, 10);
  assert.deepEqual([...api, ...faults], []);
});

test("a list and a single entry give the same calendar and leave unknown settings null", async () => {
  const { api, run, sent, faults, lookups } = world();
  const listed = await run(call(listCalendars, { account: "work" }));
  const single = await run(
    call(getListEntry, { account: "work", calendar_id: team })
  );
  assert.ok(Result.isSuccess(listed));
  assert.ok(Result.isSuccess(single));
  const expected = {
    access_role: null,
    calendar_name: "Team",
    color: null,
    default_reminders: null,
    email_notifications: null,
    hidden: null,
    id: team,
    primary: null,
    selected: null,
    summary: "Team",
    time_zone: "Europe/Paris",
  };
  assert.deepEqual(single.success, expected);
  assert.deepEqual(listed.success, {
    calendars: [{ ...expected, account: "work" }],
    missed: [],
  });
  const pages = [
    { account: "work", tool: "list_calendars", arguments: { pageSize: 250 } },
    {
      account: "work",
      tool: "list_calendars",
      arguments: { pageSize: 250, pageToken: "more" },
    },
  ];
  assert.deepEqual(sent, [...pages, ...pages]);
  assert.deepEqual(lookups, ["work", "work"]);
  assert.deepEqual([...api, ...faults], []);
});

test("ten calendar pages say when there are more, even with no titles", async () => {
  const { api, run, sent, faults } = world(({ arguments: { pageToken } }) => {
    const index = Number(pageToken ?? "0");
    return toolReply.answers({
      calendars: [{ id: `c${index}@example.com` }],
      nextPageToken: String(index + 1),
    });
  });
  const result = await run(call(listCalendars, { account: "work" }));
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.calendars.length, 10);
  assert.equal(result.success.calendars[9]?.summary, null);
  assert.equal(result.success.calendars[9]?.calendar_name, null);
  assert.equal(result.success.truncated, true);
  assert.equal(sent.length, 10);
  assert.deepEqual([...api, ...faults], []);
});

test("the automatic agenda follows calendar pages and warns that ticks are unknown", async () => {
  const { api, run, sent, faults, lookups } = world();
  const result = await run(call(agenda, { account: "work", ...range }));
  assert.ok(Result.isSuccess(result), String(result));
  assert.equal(result.success.ticks_unknown, true);
  assert.equal(result.success.truncated, false);
  assert.equal(result.success.events[0]?.calendar_id, team);
  assert.deepEqual(
    sent.map(({ tool }) => tool),
    ["list_calendars", "list_calendars", "list_events"]
  );
  assert.equal(sent[2]?.arguments.calendarId, team);
  assert.deepEqual(lookups, ["work"]);
  assert.deepEqual([...api, ...faults], []);
});

test("the automatic agenda reads at most 25 calendars across accounts and says when there are more", async () => {
  const { api, run, sent, faults, lookups } = world(
    ({ tool, account }) =>
      tool === "list_calendars"
        ? toolReply.answers({
            calendars: Array.from(
              { length: account === "work" ? 20 : 10 },
              (_, i) => ({
                id: `c${i}@example.com`,
              })
            ),
          })
        : toolReply.answers({ events: [] }),
    250,
    ["work", "second"]
  );
  const result = await run(call(agenda, { ...range }));
  assert.ok(Result.isSuccess(result), String(result));
  assert.equal(result.success.ticks_unknown, true);
  assert.equal(result.success.truncated, true);
  assert.equal(result.success.more_calendars, true);
  assert.equal(sent.filter(({ tool }) => tool === "list_events").length, 25);
  assert.equal(
    sent.filter(
      ({ tool, account }) => tool === "list_events" && account === "second"
    ).length,
    5
  );
  assert.deepEqual(lookups, ["work", "second"]);
  assert.deepEqual([...api, ...faults], []);
});

test("explicit calendar ids bypass discovery and have no tick warning", async () => {
  const ids = Array.from({ length: 26 }, (_, i) => `c${i}@example.com`);
  const { api, run, sent, faults } = world(() =>
    toolReply.answers({ events: [] })
  );
  const result = await run(
    call(agenda, { account: "work", calendar_ids: ids, ...range })
  );
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.ticks_unknown, undefined);
  assert.equal(result.success.truncated, false);
  assert.equal(sent.length, 26);
  assert.ok(sent.every(({ tool }) => tool === "list_events"));
  assert.deepEqual([...api, ...faults], []);
});

test("the agenda can sort an all-day event using the listed zone when the event page omits it", async () => {
  const { api, run, faults } = world(({ tool }) =>
    tool === "list_calendars"
      ? toolReply.answers({ calendars: [calendar] })
      : toolReply.answers({
          events: [
            {
              id: "timed",
              start: { dateTime: "2027-03-27T23:30:00Z" },
              end: { dateTime: "2027-03-28T00:00:00Z" },
            },
            {
              id: "day",
              start: { date: "2027-03-28" },
              end: { date: "2027-03-29" },
            },
          ],
        })
  );
  const result = await run(call(agenda, { account: "work", ...range }));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(
    result.success.events.map(({ id }) => id),
    ["day", "timed"]
  );
  assert.deepEqual([...api, ...faults], []);
});

test("an automatic agenda asks for ticks only on the API account", async () => {
  const { api, run, faults, sent } = world();
  const result = await run(call(agenda, range));
  assert.ok(Result.isSuccess(result));
  assert.equal(result.success.ticks_unknown, true);
  assert.deepEqual(result.success.missed, []);
  assert.deepEqual(
    api.map(({ account, path }) => [account, path]),
    [["personal", "/calendar/v3/users/me/calendarList"]]
  );
  assert.deepEqual(
    sent.map(({ account, tool }) => [account, tool]),
    [
      ["work", "list_calendars"],
      ["work", "list_calendars"],
      ["work", "list_events"],
    ]
  );
  assert.deepEqual(faults, []);
});
