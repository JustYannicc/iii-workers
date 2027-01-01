// The calendar event's poll against a stand-in for connect: reading every event for a sync token,
// following the token, a dropped token, and what each change reports. No engine and no Google.
import assert from "node:assert/strict";

import type { Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { PollFailed } from "iii-effect-adapters/changes";
import { test } from "vitest";

import { EventChange } from "../src/contracts.ts";
import { pollEvents } from "../src/event-watch.ts";
import { settings } from "../src/settings.ts";
import { withConnect } from "./harness.ts";

const pollOnce = defineFunction({
  description: "Test: one poll of the calendar event.",
  error: PollFailed,
  id: "google-calendar::test-poll",
  input: Schema.Struct({
    label: Schema.String,
    stored: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    changes: Schema.Array(EventChange),
    cursor: Schema.String,
    more: Schema.Boolean,
    restarted: Schema.optional(Schema.String),
    unreadable: Schema.optional(Schema.Array(Schema.String)),
  }),
});

const Cursor = Schema.fromJsonString(
  Schema.Struct({
    page: Schema.optionalKey(Schema.String),
    phase: Schema.String,
    since: Schema.String,
    token: Schema.optionalKey(Schema.String),
  })
);
const cursorOf = Schema.decodeUnknownSync(Cursor);

const SINCE = "2026-12-10T10:00:00.000Z";
const following = (
  token: string,
  account = "work",
  calendar = "primary",
  phase = "following"
) =>
  JSON.stringify({
    account,
    calendar,
    phase,
    since: SINCE,
    token,
  });

const poll = (
  answer: (sent: Sent) => { status: number; body: unknown },
  stored?: string,
  label = "primary"
) => {
  const standIn = withConnect(
    serve(
      implement(pollOnce, (input) => pollEvents(input.stored, input.label))
    ).pipe(
      Layer.provide(
        settings.of({
          agendaDays: 7,
          concurrency: 4,
          dueLimit: 1000,
          eventAttempts: 5,
          mostEvents: 250,
          pollSeconds: 60,
          watchAccount: "",
          watchCalendars: [
            { calendar: "primary", label: "primary" },
            { calendar: "c_team_calendar", label: "team" },
          ],
        })
      )
    ),
    answer
  );
  return {
    result: standIn.run(
      call(pollOnce, stored === undefined ? { label } : { label, stored })
    ),
    sent: standIn.sent,
  };
};

/** What every page is asked for, the first and any after it: no title, guest or place. */
const ASKED = {
  fields:
    "updated,nextPageToken,nextSyncToken,items(id,status,created,updated,recurringEventId)",
  maxResults: "2500",
};

test("the first poll reads every event, a page at a time, to find a sync token, and reports none", async () => {
  const first = poll(() => ({
    body: {
      items: [
        {
          created: "2026-01-01T00:00:00Z",
          id: "e1",
          updated: "2026-12-09T08:00:00Z",
        },
      ],
      nextPageToken: "p2",
    },
    status: 200,
  }));
  const done = await first.result;
  assert.ok(done._tag === "Success");
  assert.deepEqual(done.success.changes, []);
  assert.equal(done.success.more, true);
  assert.deepEqual(first.sent[0]?.query, ASKED);
  assert.equal(first.sent[0]?.path, "/calendar/v3/calendars/primary/events");
  const last = poll(
    () => ({ body: { items: [], nextSyncToken: "s1" }, status: 200 }),
    done.success.cursor
  );
  const ended = await last.result;
  assert.ok(ended._tag === "Success");
  assert.deepEqual(last.sent[0]?.query, { ...ASKED, pageToken: "p2" });
  assert.deepEqual(ended.success.changes, []);
  assert.equal(ended.success.more, false);
  // Google's own time, from the newest event it answered: never this worker's clock.
  assert.deepEqual(cursorOf(ended.success.cursor), {
    phase: "following",
    since: "2026-12-09T08:00:00Z",
    token: "s1",
  });
});

test("following the token reports each event created, changed or cancelled, by id only", async () => {
  const { result, sent } = poll(
    () => ({
      body: {
        items: [
          {
            created: "2026-12-10T10:05:00Z",
            id: "new",
            status: "confirmed",
            summary: "Private title",
            updated: "2026-12-10T10:05:00Z",
          },
          {
            created: "2026-11-01T00:00:00Z",
            id: "moved",
            status: "confirmed",
            updated: "2026-12-10T10:06:00Z",
          },
          // A cancellation may come with nothing but the id and the status.
          { id: "gone", status: "cancelled" },
          {
            created: "2026-11-01T00:00:00Z",
            id: "weekly_20261211",
            recurringEventId: "weekly",
            status: "confirmed",
            updated: "2026-12-10T10:08:00Z",
          },
        ],
        nextSyncToken: "s2",
      },
      status: 200,
    }),
    following("s1")
  );
  const done = await result;
  assert.ok(done._tag === "Success");
  assert.deepEqual(sent[0]?.query, { ...ASKED, syncToken: "s1" });
  assert.deepEqual(
    done.success.changes.map(({ calendar_event_id, kind }) => [
      calendar_event_id,
      kind,
    ]),
    // A cancellation without a time of Google's sorts at the previous poll's newest time.
    [
      ["gone", "cancelled"],
      ["new", "created"],
      ["moved", "changed"],
      ["weekly_20261211", "changed"],
    ]
  );
  // The record and Google's time of the change; a cancellation a fixed marker. Never the token.
  assert.deepEqual(
    done.success.changes.map(({ event_id }) => event_id),
    [
      "work/primary/gone/cancelled",
      "work/primary/new/2026-12-10T10:05:00Z",
      "work/primary/moved/2026-12-10T10:06:00Z",
      "work/primary/weekly_20261211/2026-12-10T10:08:00Z",
    ]
  );
  assert.equal(done.success.changes[3]?.recurring_event_id, "weekly");
  assert.deepEqual(done.success.changes[1], {
    account: "work",
    at: "2026-12-10T10:05:00Z",
    calendar_event_id: "new",
    calendar: "primary",
    event_id: "work/primary/new/2026-12-10T10:05:00Z",
    kind: "created",
  });
  assert.ok(!JSON.stringify(done.success).includes("Private title"));
  assert.deepEqual(cursorOf(done.success.cursor), {
    phase: "following",
    since: "2026-12-10T10:08:00Z",
    token: "s2",
  });
});

test.each(["sync", "full"])(
  "a token from before the watch asked for fields (%s) is not followed: it starts again from now",
  async (phase) => {
    const { result, sent } = poll(
      () => ({ body: { items: [], nextSyncToken: "s9" }, status: 200 }),
      following("s1", "work", "primary", phase)
    );
    const done = await result;
    assert.ok(done._tag === "Success");
    assert.deepEqual(sent[0]?.query, ASKED);
    assert.equal(done.success.restarted, "token_dropped");
    assert.equal(cursorOf(done.success.cursor).token, "s9");
  }
);

test("a token Google dropped (410) starts reading every event again; other refusals back off", async () => {
  const gone = await poll(
    () => ({ body: { error: { code: 410, message: "Gone" } }, status: 410 }),
    following("s1")
  ).result;
  assert.ok(gone._tag === "Success");
  assert.deepEqual(gone.success.changes, []);
  assert.equal(gone.success.more, true);
  assert.equal(gone.success.restarted, "token_dropped");
  assert.deepEqual(cursorOf(gone.success.cursor), {
    phase: "reading",
    since: "2026-12-10T10:00:00.000Z",
  });
  const limited = await poll(
    () => ({ body: { error: { code: 429, message: "Rate" } }, status: 429 }),
    following("s1")
  ).result;
  assert.ok(limited._tag === "Failure");
  assert.equal(limited.failure._tag, "PollFailed");
});

// A page with nothing changed.
const page = () => ({
  body: { items: [], nextSyncToken: "s9" },
  status: 200,
});

test("a cursor for another calendar or account starts again from now, saying why", async () => {
  const calendar = await poll(page, following("s1", "work", "team")).result;
  assert.ok(calendar._tag === "Success");
  assert.equal(calendar.success.restarted, "settings_changed");
  const account = await poll(page, following("s1", "home")).result;
  assert.ok(account._tag === "Success");
  assert.equal(account.success.restarted, "account_changed");
  const first = await poll(page).result;
  assert.ok(first._tag === "Success");
  assert.equal(first.success.restarted, undefined);
});

// One event changed, whichever token the poll followed.
const oneChange = () => ({
  body: {
    items: [
      {
        created: "2026-11-01T00:00:00Z",
        id: "e1",
        status: "confirmed",
        updated: "2026-12-10T10:05:00Z",
      },
    ],
    nextSyncToken: "s3",
  },
  status: 200,
});

test("one change has one id whichever token it came after, so two copies raise it once", async () => {
  const [one, two] = await Promise.all([
    poll(oneChange, following("s1")).result,
    poll(oneChange, following("s2")).result,
  ]);
  assert.ok(one._tag === "Success" && two._tag === "Success");
  assert.deepEqual(
    one.success.changes.map(({ event_id }) => event_id),
    two.success.changes.map(({ event_id }) => event_id)
  );
});

test("a watched calendar other than primary carries its label, never its id", async () => {
  const { result, sent } = poll(
    () => ({
      body: {
        items: [
          {
            created: "2026-11-01T00:00:00Z",
            id: "e1",
            status: "confirmed",
            updated: "2026-12-10T10:05:00Z",
          },
        ],
        nextSyncToken: "s2",
      },
      status: 200,
    }),
    following("s1", "work", "c_team_calendar"),
    "team"
  );
  const done = await result;
  assert.ok(done._tag === "Success");
  assert.equal(sent[0]?.path, "/calendar/v3/calendars/c_team_calendar/events");
  assert.deepEqual(
    done.success.changes.map(({ calendar, event_id }) => [calendar, event_id]),
    [["team", "work/team/e1/2026-12-10T10:05:00Z"]]
  );
  assert.ok(!JSON.stringify(done.success.changes).includes("c_team_calendar"));
});

test("a label watchCalendars no longer names fails the poll, saying so", async () => {
  const done = await poll(page, following("s1"), "gone").result;
  assert.ok(done._tag === "Failure");
  assert.equal(done.failure._tag, "PollFailed");
  assert.match(done.failure.reason, /no calendar labelled gone/u);
});

test("the first poll's starting time is Google's, from its answer, never this worker's clock", async () => {
  const done = await poll(() => ({
    body: {
      items: [{ id: "e1", updated: "2026-12-01T08:00:00Z" }],
      nextSyncToken: "s1",
      updated: "2026-12-09T09:00:00Z",
    },
    status: 200,
  })).result;
  assert.ok(done._tag === "Success");
  assert.equal(cursorOf(done.success.cursor).since, "2026-12-09T09:00:00Z");
});

// A page with one event cancelled at `updated`.
const cancelled = (updated: string) => () => ({
  body: {
    items: [{ id: "e1", status: "cancelled", updated }],
    nextSyncToken: "s9",
  },
  status: 200,
});

test("a cancellation keeps Google's change time, so cancelled, restored and cancelled again is two ids", async () => {
  const [first, again] = await Promise.all([
    poll(cancelled("2026-12-10T10:00:00Z"), following("s1")).result,
    poll(cancelled("2026-12-11T10:00:00Z"), following("s2")).result,
  ]);
  assert.ok(first._tag === "Success" && again._tag === "Success");
  assert.deepEqual(
    [...first.success.changes, ...again.success.changes].map(
      ({ event_id }) => event_id
    ),
    [
      "work/primary/e1/cancelled/2026-12-10T10:00:00Z",
      "work/primary/e1/cancelled/2026-12-11T10:00:00Z",
    ]
  );
});
