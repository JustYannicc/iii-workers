// The functions that read across accounts, against stand-ins for connect::request and
// connect::accounts::list: which accounts and calendars they ask, and how the answers combine.
import assert from "node:assert/strict";

import { getAccount, request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Latch, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { agenda, BadTimes, freeBusy, listCalendars } from "../src/contracts.ts";
import { account, at, functions, google, withConnect } from "./harness.ts";

const accounts = [
  account("personal"),
  account("work"),
  account("photos-only", ["photos"]),
];

// Calendar lists and events as Google documents them
// (https://developers.google.com/workspace/calendar/api/v3/reference/calendarList#resource,
// https://developers.google.com/workspace/calendar/api/v3/reference/events#resource).
const lists: Record<string, unknown[]> = {
  personal: [
    {
      accessRole: "owner",
      backgroundColor: "#9fe1e7",
      id: "ada@example.com",
      primary: true,
      selected: true,
      summary: "ada@example.com",
      timeZone: "America/Chicago",
    },
    {
      accessRole: "reader",
      hidden: true,
      id: "hidden@example.org",
      selected: true,
      summary: "Hidden",
    },
    {
      accessRole: "reader",
      id: "unticked@example.org",
      summary: "Unticked",
    },
  ],
  work: [
    {
      accessRole: "owner",
      id: "ada@example.net",
      primary: true,
      selected: true,
      summary: "Ada",
    },
    {
      accessRole: "writer",
      id: "team@example.org",
      selected: true,
      summary: "Team",
      summaryOverride: "My team",
    },
  ],
};

const events: Record<string, unknown[]> = {
  "ada@example.com": [
    {
      end: { dateTime: "2026-12-09T11:00:00-06:00" },
      id: "p-timed",
      start: { dateTime: "2026-12-09T10:00:00-06:00" },
      summary: "Dentist",
    },
    {
      end: { date: "2026-12-10" },
      id: "p-day",
      start: { date: "2026-12-09" },
      summary: "Birthday",
      transparency: "transparent",
    },
  ],
  "ada@example.net": [
    {
      attendees: [
        {
          email: "ada@example.net",
          responseStatus: "tentative",
          self: true,
        },
      ],
      end: { dateTime: "2026-12-09T09:00:00Z" },
      id: "w-early",
      recurringEventId: "w",
      start: { dateTime: "2026-12-09T08:30:00Z" },
      summary: "Standup",
    },
  ],
};

const calendarApi = google((sent) => {
  if (sent.path === "/calendar/v3/users/me/calendarList") {
    return { items: lists[sent.account ?? ""] ?? [] };
  }
  const match = /^\/calendar\/v3\/calendars\/(?<id>[^/]+)\/events$/u.exec(
    sent.path
  );
  const id = decodeURIComponent(match?.groups?.id ?? "");
  return events[id] === undefined ? undefined : { items: events[id] };
});

const range = { from: "2026-12-08T00:00:00Z", to: "2026-12-15T00:00:00Z" };

test("the agenda reads every shown calendar of every account with Calendar on, sorted by day and start", async () => {
  const { run, sent } = withConnect(functions(accounts), calendarApi);
  const result = await run(call(agenda, range));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const asked = sent
    .filter((each) => each.path.endsWith("/events"))
    .map((each) => `${each.account} ${decodeURIComponent(each.path)}`)
    .toSorted();
  assert.deepEqual(asked, [
    "personal /calendar/v3/calendars/ada@example.com/events",
    "work /calendar/v3/calendars/ada@example.net/events",
    "work /calendar/v3/calendars/team@example.org/events",
  ]);
  assert.deepEqual(sent.find((each) => each.path.endsWith("/events"))?.query, {
    maxResults: "250",
    orderBy: "startTime",
    singleEvents: "true",
    timeMax: "2026-12-15T00:00:00Z",
    timeMin: "2026-12-08T00:00:00Z",
  });
  const { events: found, missed, missed_calendars, truncated } = result.success;
  assert.deepEqual(
    found.map((each) => [
      each.account,
      each.calendar_id,
      each.id,
      each.when?.all_day,
      each.busy,
    ]),
    [
      ["personal", "ada@example.com", "p-day", true, false],
      ["work", "ada@example.net", "w-early", false, true],
      ["personal", "ada@example.com", "p-timed", false, true],
    ]
  );
  assert.equal(found[1]?.my_response, "tentative");
  assert.equal(found[1]?.recurring_event_id, "w");
  assert.deepEqual(missed, []);
  assert.deepEqual(missed_calendars, [
    {
      account: "work",
      calendar_id: "team@example.org",
      reason: "Google Calendar answered HTTP 404: has nothing there",
    },
  ]);
  assert.equal(truncated, false);
});

test("an account none of whose calendars answers is missed, and the others still answer", async () => {
  const { run } = withConnect(
    functions(accounts),
    google((sent) =>
      sent.account === "work" && sent.path.endsWith("/events")
        ? undefined
        : calendarApi(sent).body
    )
  );
  const result = await run(
    call(agenda, {
      ...range,
      calendar_ids: ["ada@example.com", "ada@example.net"],
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.missed.map((each) => each.account),
    ["work"]
  );
  assert.ok(result.success.events.every((each) => each.account === "personal"));
});

test("named calendars replace the shown ones, pages are followed, and the setting caps a calendar", async () => {
  const pages: Record<string, unknown> = {
    "": {
      items: [
        { end: { date: "2026-12-10" }, id: "a", start: { date: "2026-12-09" } },
      ],
      nextPageToken: "p2",
    },
    p2: {
      items: [
        { end: { date: "2026-12-11" }, id: "b", start: { date: "2026-12-10" } },
      ],
      nextPageToken: "p3",
    },
  };
  const { run, sent } = withConnect(
    functions(accounts, { mostEvents: 2 }),
    google((asked) => pages[asked.query?.pageToken ?? ""])
  );
  const result = await run(
    call(agenda, {
      ...range,
      account: "work",
      calendar_ids: ["primary"],
      query: "plants",
      time_zone: "America/Chicago",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    sent.map((each) => [
      each.account,
      each.path,
      each.query?.maxResults,
      each.query?.pageToken,
      each.query?.q,
      each.query?.timeZone,
    ]),
    [
      [
        "work",
        "/calendar/v3/calendars/primary/events",
        "2",
        undefined,
        "plants",
        "America/Chicago",
      ],
      [
        "work",
        "/calendar/v3/calendars/primary/events",
        "1",
        "p2",
        "plants",
        "America/Chicago",
      ],
    ]
  );
  assert.deepEqual(
    result.success.events.map((each) => each.id),
    ["a", "b"]
  );
  assert.equal(result.success.truncated, true);
});

test("without a range the agenda looks from now as far as the setting says", async () => {
  const { run, sent } = withConnect(
    functions(accounts, { agendaDays: 3 }),
    calendarApi
  );
  const before = Date.now();
  const result = await run(call(agenda, { account: "personal" }));
  assert.ok(result._tag === "Success");
  const query = sent.find((each) => each.path.endsWith("/events"))?.query ?? {};
  const from = Date.parse(query.timeMin ?? "");
  assert.ok(from >= before && from <= Date.now());
  assert.equal(Date.parse(query.timeMax ?? "") - from, 3 * 86_400_000);
});

test("a range that ends before it starts fails before anything is asked", async () => {
  const { run, sent } = withConnect(functions(accounts), calendarApi);
  const backwards = {
    from: "2026-12-09T00:00:00Z",
    to: "2026-12-08T00:00:00+01:00",
  };
  const results = await Promise.all([
    run(call(agenda, backwards)),
    run(call(freeBusy, backwards)),
  ]);
  assert.ok(
    results.every(
      (result) =>
        result._tag === "Failure" && result.failure instanceof BadTimes
    )
  );
  assert.deepEqual(sent, []);
});

test("the calendars of every account, hidden ones too, with what the account may do", async () => {
  const { run, sent } = withConnect(functions(accounts), calendarApi);
  const result = await run(call(listCalendars, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    sent.map((each) => each.query?.showHidden),
    ["true", "true"]
  );
  const calendars = result.success.calendars.toSorted((a, b) =>
    a.id.localeCompare(b.id)
  );
  assert.equal(calendars.length, 5);
  assert.deepEqual(calendars[0], {
    access_role: "owner",
    account: "personal",
    calendar_name: "ada@example.com",
    color: "#9fe1e7",
    default_reminders: [],
    email_notifications: [],
    hidden: false,
    id: "ada@example.com",
    primary: true,
    selected: true,
    summary: "ada@example.com",
    time_zone: "America/Chicago",
  });
  assert.equal(
    calendars.find((each) => each.id.startsWith("team"))?.summary,
    "My team"
  );
});

test("busy times of every account, merged, and each account's own", async () => {
  // https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query#response
  const busy: Record<string, unknown> = {
    personal: {
      calendars: {
        primary: {
          busy: [
            {
              end: "2026-12-09T11:00:00+01:00",
              start: "2026-12-09T10:00:00+01:00",
            },
            { end: "2026-12-09T15:00:00Z", start: "2026-12-09T14:00:00Z" },
          ],
        },
      },
      kind: "calendar#freeBusy",
    },
    work: {
      calendars: {
        primary: {
          busy: [
            { end: "2026-12-09T09:30:00Z", start: "2026-12-09T08:30:00Z" },
          ],
        },
        "bo@example.com": {
          busy: [],
          errors: [{ domain: "global", reason: "notFound" }],
        },
      },
      kind: "calendar#freeBusy",
    },
  };
  const { run, sent } = withConnect(
    functions(accounts),
    google((asked) => busy[asked.account ?? ""])
  );
  const result = await run(
    call(freeBusy, { ...range, calendar_ids: ["primary", "bo@example.com"] })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(sent[0]?.body, {
    items: [{ id: "primary" }, { id: "bo@example.com" }],
    timeMax: "2026-12-15T00:00:00Z",
    timeMin: "2026-12-08T00:00:00Z",
  });
  assert.equal(sent[0]?.path, "/calendar/v3/freeBusy");
  assert.deepEqual(result.success.busy, [
    { end: "2026-12-09T10:00:00.000Z", start: "2026-12-09T08:30:00.000Z" },
    { end: "2026-12-09T15:00:00.000Z", start: "2026-12-09T14:00:00.000Z" },
  ]);
  const work = result.success.accounts.find((each) => each.account === "work");
  assert.deepEqual(work?.calendars[1], {
    busy: [],
    calendar_id: "bo@example.com",
    errors: ["notFound"],
  });
  assert.equal(result.success.from, range.from);
  assert.equal(result.success.complete, false);
});

test("the wide event counts what was read and names no title, guest or calendar", async () => {
  const seen: WideEvent[] = [];
  const connect = serve(
    implement(getAccount, (input) =>
      Effect.succeed(account(input.account ?? "personal"))
    ),
    implement(request, (sent: Sent) =>
      Effect.sync(() => ({
        account: sent.account ?? "work",
        ...calendarApi(asSent(sent)),
      }))
    )
  );
  const layer = Layer.mergeAll(functions(accounts), connect).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          seen.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    Effect.result(call(agenda, range)).pipe(Effect.provide(layer))
  );
  await Effect.runPromise(
    waitFor("the agenda's wide event", () =>
      seen.some((each) => "agenda" in each)
    )
  );
  const event = seen.find((each) => "agenda" in each);
  assert.deepEqual(event?.agenda, {
    calendars: 2,
    calendars_missed: 1,
    events: 3,
    truncated: false,
  });
  const text = JSON.stringify(seen);
  for (const secret of [
    "Dentist",
    "Standup",
    "My team",
    "ada@example.com",
    "ada@example.net",
    "team@example.org",
    "hidden@example.org",
  ]) {
    assert.ok(!text.includes(secret), `${secret} reached a wide event`);
  }
});

test("calendars in different time zones interleave by the moment their events start", async () => {
  // Without time_zone Google writes each calendar's times in its own zone, and the day as written
  // differs: 20:00 in New York on the 9th is after 00:30 in Tokyo on the 10th.
  const zoned: Record<string, unknown> = {
    "ny@example.net": {
      items: [
        {
          end: { dateTime: "2026-12-09T21:00:00-05:00" },
          id: "ny-evening",
          start: { dateTime: "2026-12-09T20:00:00-05:00" },
        },
      ],
      timeZone: "America/New_York",
    },
    "tk@example.com": {
      items: [
        {
          end: { date: "2026-12-11" },
          id: "tk-day",
          start: { date: "2026-12-10" },
        },
        {
          end: { dateTime: "2026-12-10T01:00:00+09:00" },
          id: "tk-night",
          start: { dateTime: "2026-12-10T00:30:00+09:00" },
        },
      ],
      timeZone: "Asia/Tokyo",
    },
  };
  const { run } = withConnect(
    functions(accounts),
    google((sent) => {
      const id = decodeURIComponent(sent.path.split("/")[4] ?? "");
      return zoned[id];
    })
  );
  const result = await run(
    call(agenda, {
      ...range,
      account: "personal",
      calendar_ids: ["ny@example.net", "tk@example.com"],
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // Midnight in Tokyo (15:00Z on the 9th), then 15:30Z, then 01:00Z on the 10th.
  assert.deepEqual(
    result.success.events.map((each) => each.id),
    ["tk-day", "tk-night", "ny-evening"]
  );
});

test("two API accounts can both be reading their calendar lists at once", async () => {
  const together = Latch.makeUnsafe();
  const reading = new Set<unknown>();
  const { run } = withConnect(
    functions(accounts, { concurrency: 2 }),
    calendarApi,
    {
      intercept: ({ functionId, payload }, proceed) => {
        if (
          functionId !== request.id ||
          at(payload, "path") !== "/calendar/v3/users/me/calendarList"
        ) {
          return proceed;
        }
        return Effect.gen(function* overlap() {
          reading.add(at(payload, "account"));
          if (reading.size === 2) {
            yield* together.open;
          }
          yield* together.await;
          return yield* proceed;
        });
      },
    }
  );
  const result = await run(call(agenda, range));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.missed, []);
  assert.deepEqual(reading, new Set(["personal", "work"]));
});
