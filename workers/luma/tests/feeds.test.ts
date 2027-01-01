// The feeds: calendars and Discover pages through iii's web worker; the person's own through connect, which
// adds the link's key, as the watcher reads it.
import assert from "node:assert/strict";

import { CallFailed, call } from "iii-effect";
import { test } from "vitest";

import {
  addWatch,
  calendarEvents,
  check,
  FeedUnavailable,
} from "../src/contracts.ts";
import { ics, luma, ok, text } from "./fixtures.ts";

const upcoming = ics([
  {
    end: "20990115T210000Z",
    id: "evt-Mine1",
    location: "Main Hall",
    name: "Mine",
    start: "20990115T180000Z",
  },
]);

test.each([
  ["cal-Abc123", "https://api.lu.ma/ics/get?entity=calendar&id=cal-Abc123"],
  [
    "discplace-City1",
    "https://api.lu.ma/ics/get?entity=discover&id=discplace-City1",
  ],
])(
  "the public feed for %s is read through the web worker without an account",
  async (id, url) => {
    const { fetched, run, sent } = luma(text(""), {
      web: () => ({ body: upcoming, status: 200 }),
    });
    const result = await run(call(calendarEvents, { calendar_id: id }));
    assert.ok(result._tag === "Success");
    assert.deepEqual(fetched, [url]);
    assert.deepEqual(sent, []);
    assert.deepEqual(result.success.unreadable_events, {
      missing_uid: 0,
      unreadable_start: 0,
    });
    assert.equal(result.success.events[0]?.event_id, "evt-Mine1");
    assert.equal(result.success.events[0]?.location, "Main Hall");
  }
);

test("an empty window still reports events the feed could not place", async () => {
  const body = upcoming.replace(
    "END:VCALENDAR",
    [
      "BEGIN:VEVENT",
      "DTSTART:20990115T180000Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:evt-B",
      "DTSTART:unknown",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:evt-C",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n")
  );
  const { run } = luma(text(""), { web: () => ({ body, status: 200 }) });
  const result = await run(
    call(calendarEvents, {
      after: "2099-02-01T00:00:00Z",
      calendar_id: "cal-Abc123",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    events: [],
    unreadable_events: { missing_uid: 2, unreadable_start: 2 },
  });
});

test.each(["discplace-", "discplace-City/1", "discover-City1"])(
  "reading and watching refuse %s before fetching a feed",
  async (id) => {
    const { fetched, run } = luma(text(""));
    const read = await run(call(calendarEvents, { calendar_id: id }));
    const watch = await run(call(addWatch, { id }));
    for (const result of [read, watch]) {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof CallFailed
      );
      assert.equal(result.failure.code, "invalid_input");
    }
    assert.deepEqual(fetched, []);
  }
);

test("a feed Luma will not give, or a web worker that is away, is FeedUnavailable", async () => {
  const missing = luma(text(""), {
    web: () => ({ body: "nope", status: 404 }),
  });
  const refused = await missing.run(
    call(calendarEvents, { calendar_id: "cal-Abc123" })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof FeedUnavailable
  );
  assert.match(refused.failure.message, /HTTP 404/u);
  const away = luma(text(""), { web: () => "away" });
  const down = await away.run(
    call(calendarEvents, { calendar_id: "cal-Abc123" })
  );
  assert.ok(down._tag === "Failure" && down.failure instanceof FeedUnavailable);
});

test("an answer that is not a calendar is FeedUnavailable, never an empty list", async () => {
  const { run } = luma(text(""), { web: () => ({ body: "", status: 200 }) });
  const empty = await run(call(calendarEvents, { calendar_id: "cal-Abc123" }));
  assert.ok(
    empty._tag === "Failure" && empty.failure instanceof FeedUnavailable
  );
});

test("the person's feed goes through connect as luma-feed, and a page that is not a calendar is skipped", async () => {
  const { run, sent } = luma((request) =>
    request.path === "/ics/get"
      ? text("<html>Checking your browser</html>")
      : ok({ entries: [], has_more: false })
  );
  const result = await run(call(check, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    sent.find((s) => s.path === "/ics/get"),
    {
      accept: "text/calendar",
      account: "work",
      answer: "base64",
      method: "GET",
      path: "/ics/get",
      query: { entity: "user" },
      service: "luma-feed",
    }
  );
  assert.deepEqual(
    result.success.skipped.map((s) => s.source),
    ["mine:default"]
  );
  assert.match(result.success.skipped[0]?.reason ?? "", /not a calendar/u);
});
