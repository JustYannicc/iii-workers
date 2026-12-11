// The feeds: a public calendar's through iii's web worker; the person's own through connect, which
// adds the link's key, as the watcher reads it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import { calendarEvents, check, FeedUnavailable } from "../src/contracts.ts";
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

await test("a calendar's public feed is read through the web worker, no account involved", async () => {
  const { fetched, run, sent } = luma(text(""), {
    web: () => ({ body: upcoming, status: 200 }),
  });
  const result = await run(call(calendarEvents, { calendar_id: "cal-Abc123" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(fetched, [
    "https://api.lu.ma/ics/get?entity=calendar&id=cal-Abc123",
  ]);
  assert.deepEqual(sent, []);
  assert.equal(result.success.events[0]?.event_id, "evt-Mine1");
  assert.equal(result.success.events[0]?.location, "Main Hall");
});

await test("a feed Luma will not give, or a web worker that is away, is FeedUnavailable", async () => {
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

await test("an answer that is not a calendar is FeedUnavailable, never an empty list", async () => {
  const { run } = luma(text(""), { web: () => ({ body: "", status: 200 }) });
  const empty = await run(call(calendarEvents, { calendar_id: "cal-Abc123" }));
  assert.ok(
    empty._tag === "Failure" && empty.failure instanceof FeedUnavailable
  );
});

await test("the person's feed goes through connect as luma-feed, and a page that is not a calendar is skipped", async () => {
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
