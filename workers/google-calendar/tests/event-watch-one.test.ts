// The watch of one calendar event: what it reads of Google's answer and what counts as news. The
// rules every watch keeps are tested in iii-effect-adapters.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Answer, StandInOptions } from "connect/testing";
import { Layer, Result, Schema } from "effect";
import { call } from "iii-effect";
import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import { eventWatchOne } from "../src/event-watch-one-contracts.ts";
import { eventNews, eventWatching, stateOf } from "../src/event-watch-one.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const NAMED = { account: "work", calendar_event_id: "e1" };
const NOW = Date.parse("2026-12-24T12:00:00Z");
const EVENT = {
  attendees: [
    { responseStatus: "accepted", self: true },
    { responseStatus: "needsAction" },
    { responseStatus: "declined" },
  ],
  end: { dateTime: "2026-12-28T11:00:00+01:00" },
  start: { dateTime: "2026-12-28T10:00:00+01:00" },
  status: "confirmed",
  updated: "2026-12-20T09:00:00Z",
};

const watchEvent = async (answer: Answer, options?: StandInOptions) =>
  await withConnect(
    eventWatching.layer.pipe(
      Layer.provide(
        settings.of({
          agendaDays: 7,
          concurrency: 4,
          dueLimit: 1000,
          eventAttempts: 5,
          mostEvents: 250,
          pollSeconds: 60,
          watchAccount: "",
          watchCalendars: [],
        })
      )
    ),
    answer,
    { service: service.service, ...options }
  ).run(
    call(eventWatchOne.watch, {
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      thing: { calendar_event_id: "e1" },
      watch_id: "w1",
    })
  );

test("on the tools a watch asks only for the fields that determine news", async () => {
  const asked: unknown[] = [];
  const series = { ...EVENT, recurrence: ["RRULE:FREQ=DAILY"] };
  const answer = Result.getOrThrow(
    await watchEvent(
      { body: series, status: 200 },
      {
        account: { agents_use: "tools" },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId === request.id) {
            asked.push(payload);
          }
          return proceed;
        },
      }
    )
  );
  assert.deepEqual(asked, [
    {
      account: "work",
      instead_of_tools: { reason: "watch" },
      method: "GET",
      params: { calendarId: "primary", eventId: "e1" },
      path: "/calendar/v3/calendars/{calendarId}/events/{eventId}",
      query: {
        fields:
          "status,start,end,updated,recurrence,attendees(responseStatus,self)",
      },
      service: "google-calendar",
    },
  ]);
  assert.equal(answer.status, "active");
});

test("the same changes are news without the title or guest addresses", () => {
  const full = {
    ...EVENT,
    attendees: EVENT.attendees.map((guest, i) => ({
      ...guest,
      email: `guest${i}@example.com`,
    })),
    summary: "Team meeting",
  };
  const before = stateOf(
    {
      ...EVENT,
      attendees: [{ self: true }, { responseStatus: "needsAction" }],
      start: { dateTime: "2026-12-28T09:00:00+01:00" },
    },
    NOW,
    NAMED
  );
  const now = stateOf(EVENT, NOW, NAMED);
  assert.deepEqual(now, stateOf(full, NOW, NAMED));
  assert.deepEqual(eventNews(before.snapshot, now.snapshot), [
    "moved",
    "guest_declined",
    "guests_changed",
  ]);
});

test("watch answers times and counts, never the title, the place or an address", async () => {
  const later = { dateTime: new Date(Date.now() + 172_800_000).toISOString() };
  const answer = Result.getOrThrow(
    await watchEvent({
      body: {
        ...EVENT,
        attendees: [{ email: "private@example.com" }],
        description: "private",
        end: later,
        id: "e1",
        location: "private",
        start: later,
        summary: "private",
      },
      status: 200,
    })
  );
  assert.equal(answer.status, "active");
  assert.equal(answer.thing.account, "work");
  assert.equal(answer.snapshot.guests, 1);
  assert.equal(JSON.stringify(answer).includes("private"), false);
});

test("a cancelled event is done at once", async () => {
  const answer = Result.getOrThrow(
    await watchEvent({ body: { status: "cancelled" }, status: 200 })
  );
  assert.deepEqual(
    [answer.status, answer.snapshot.state],
    ["completed", "cancelled"]
  );
});

test("an event Google does not know, or Google not answering, starts no watch", async () => {
  const answers = await Promise.all(
    [404, 503].map(async (status) => await watchEvent({ body: {}, status }))
  );
  for (const answer of answers) {
    assert.equal(
      Result.getOrThrow(Result.flip(answer))._tag,
      "WatchUnreadable"
    );
  }
});

test("the account itself is not one of the guests", () => {
  const { snapshot } = stateOf(EVENT, NOW, NAMED);
  assert.deepEqual(
    [
      snapshot.guests,
      snapshot.accepted,
      snapshot.declined,
      snapshot.my_answer,
      snapshot.state,
    ],
    [2, 0, 1, "accepted", "coming"]
  );
});

const at = (event: Parameters<typeof stateOf>[0], time: string) =>
  stateOf(event, Date.parse(time), NAMED).snapshot.state;

test("an event is over at its end, a whole day once it has ended everywhere, a series never", () => {
  assert.equal(at(EVENT, "2026-12-28T09:59:00Z"), "coming");
  assert.equal(at(EVENT, "2026-12-28T10:00:00Z"), "over");
  const day = { end: { date: "2026-12-26" }, start: { date: "2026-12-25" } };
  assert.equal(at(day, "2026-12-26T08:00:00Z"), "coming");
  assert.equal(at(day, "2026-12-27T00:00:00Z"), "over");
  assert.equal(
    at({ ...EVENT, recurrence: ["RRULE:FREQ=DAILY"] }, "2027-02-01T00:00:00Z"),
    "coming"
  );
  assert.notEqual(
    stateOf(EVENT, NOW, NAMED).version,
    stateOf(EVENT, Date.parse("2027-01-01T00:00:00Z"), NAMED).version
  );
});

test("a new time, an answer or other guests are news, the account's own answer is not", () => {
  const told = stateOf(EVENT, NOW, NAMED).snapshot;
  assert.deepEqual(eventNews(told, { ...told, my_answer: "declined" }), []);
  assert.deepEqual(
    eventNews(told, { ...told, start: "2026-12-28T12:00:00+01:00" }),
    ["moved"]
  );
  assert.deepEqual(eventNews(told, { ...told, accepted: 1, guests: 3 }), [
    "guest_accepted",
    "guests_changed",
  ]);
  assert.deepEqual(
    eventNews(told, { ...told, start: "2026-12-28T09:00:00Z" }),
    [],
    "the same moment in another time zone"
  );
  assert.deepEqual(eventNews(told, { ...told, tentative: 1 }), [
    "guest_tentative",
  ]);
});

test("an event never says which calendar it is in: a shared one's id is an address", () => {
  const event = JSON.stringify(
    Schema.toJsonSchemaDocument(eventWatchOne.onEvent.input)
  );
  assert.ok(event.includes('"calendar_event_id"'));
  assert.equal(event.includes('"calendar_id"'), false);
  assert.equal(event.includes('"thing"'), false);
});

test("an event lists its changes as items, and only they have a kind", () => {
  const item = { event_id: "w1/1/v", kind: "moved" };
  const event = {
    event_id: "w1/2/v",
    final_event: false,
    items: [item],
    snapshot: stateOf(EVENT, NOW, NAMED).snapshot,
    watch_id: "w1",
  };
  const read = Schema.decodeUnknownSync(eventWatchOne.onEvent.input);
  assert.deepEqual(read({ ...event, kind: "moved" }), event);
});

test("a field the watch does not take is refused by its name", () => {
  const sent = {
    expires_at: "2026-12-30T12:00:00Z",
    thing: { calendar_event_id: "e1" },
    watch_id: "w1",
  };
  const calls = {
    "google-calendar::event::unwatch": { watch_id: "w1" },
    "google-calendar::event::watch": sent,
    "google-calendar::event::watch-look": {},
  };
  const exported = Object.values(eventWatchOne);
  assert.deepEqual(droppedByWrites({ calls, exported }), []);
  const inside = { ...sent, thing: { ...sent.thing, event_id: "x" } };
  assert.throws(
    () => Schema.decodeUnknownSync(eventWatchOne.watch.input)(inside),
    /it takes no field thing\.event_id/u
  );
});
