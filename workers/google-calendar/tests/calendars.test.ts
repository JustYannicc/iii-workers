// Calendars, the calendar list, sharing rules, colours and settings, against a stand-in for
// connect: what is sent to Google Calendar and what comes back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { request } from "connect/contracts";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";

import {
  addListEntry,
  clearCalendar,
  createCalendar,
  deleteCalendar,
  deleteRule,
  getCalendar,
  getColors,
  getListEntry,
  getRule,
  getSetting,
  listRules,
  listSettings,
  removeListEntry,
  shareCalendar,
  transferCalendar,
  updateCalendar,
  updateListEntry,
  updateRule,
} from "../src/contracts.ts";
import { functions, google, withConnect } from "./harness.ts";

// https://developers.google.com/workspace/calendar/api/v3/reference/calendars#resource
const team = {
  dataOwner: "ada@example.com",
  etag: '"1"',
  id: "team@example.org",
  kind: "calendar#calendar",
  summary: "Team",
  timeZone: "America/Chicago",
};
// https://developers.google.com/workspace/calendar/api/v3/reference/calendarList#resource
const entry = {
  accessRole: "reader",
  backgroundColor: "#9fe1e7",
  foregroundColor: "#000000",
  id: "team@example.org",
  kind: "calendar#calendarListEntry",
  selected: true,
  summary: "Team",
};
// https://developers.google.com/workspace/calendar/api/v3/reference/acl#resource
const rule = {
  id: "user:bo@example.com",
  kind: "calendar#aclRule",
  role: "reader",
  scope: { type: "user", value: "bo@example.com" },
};

await test("a calendar is read, made, changed, deleted, cleared and given away", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.method === "DELETE" ||
      asked.path.endsWith("/clear") ||
      asked.path.endsWith("/transferOwnership")
        ? ""
        : team
    )
  );
  const read = await run(call(getCalendar, {}));
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success, {
    data_owner: "ada@example.com",
    description: null,
    embed_url:
      "https://calendar.google.com/calendar/embed?src=team%40example.org",
    event_labels: [],
    id: "team@example.org",
    location: null,
    public_ical_url:
      "https://calendar.google.com/calendar/ical/team%40example.org/public/basic.ics",
    summary: "Team",
    time_zone: "America/Chicago",
    working_hours: null,
  });
  const results = await Promise.all([
    run(
      call(createCalendar, { summary: "Team", time_zone: "America/Chicago" })
    ),
    run(
      call(updateCalendar, {
        calendar_id: "team@example.org",
        description: "Ours",
      })
    ),
    run(call(deleteCalendar, { calendar_id: "team@example.org" })),
    run(call(clearCalendar, { account: "work" })),
    run(
      call(transferCalendar, {
        calendar_id: "team@example.org",
        new_owner: "bo@example.com",
      })
    ),
  ]);
  assert.ok(
    results.every((each) => each._tag === "Success"),
    JSON.stringify(results)
  );
  const byPath = (path: string) =>
    sent.find((each) => each.path === path && each.method !== "GET");
  assert.deepEqual(byPath("/calendar/v3/calendars")?.body, {
    summary: "Team",
    timeZone: "America/Chicago",
  });
  assert.deepEqual(
    sent
      .filter(
        (each) => each.path === "/calendar/v3/calendars/team%40example.org"
      )
      .map((each) => [each.method, each.body]),
    [
      ["PATCH", { description: "Ours" }],
      ["DELETE", undefined],
    ]
  );
  assert.equal(byPath("/calendar/v3/calendars/primary/clear")?.method, "POST");
  assert.deepEqual(
    byPath("/calendar/v3/calendars/team%40example.org/transferOwnership")
      ?.query,
    {
      newDataOwner: "bo@example.com",
      useAdminAccess: "true",
    }
  );
});

await test("the calendar list: read one entry, add, change and remove, colours as #rrggbb", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) => (asked.method === "DELETE" ? "" : entry))
  );
  const read = await run(
    call(getListEntry, { calendar_id: "team@example.org" })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success, {
    access_role: "reader",
    color: "#9fe1e7",
    default_reminders: [],
    email_notifications: [],
    hidden: false,
    id: "team@example.org",
    primary: false,
    selected: true,
    summary: "Team",
    time_zone: null,
  });
  await run(
    call(addListEntry, { calendar_id: "team@example.org", color: "#9fe1e7" })
  );
  await run(
    call(updateListEntry, {
      calendar_id: "team@example.org",
      hidden: true,
      summary_override: "Ours",
    })
  );
  const removed = await run(
    call(removeListEntry, { calendar_id: "team@example.org" })
  );
  assert.ok(removed._tag === "Success");
  assert.deepEqual(
    sent
      .slice(1)
      .map((each) => [each.method, each.path, each.query, each.body]),
    [
      [
        "POST",
        "/calendar/v3/users/me/calendarList",
        { colorRgbFormat: "true" },
        {
          backgroundColor: "#9fe1e7",
          foregroundColor: "#000000",
          id: "team@example.org",
        },
      ],
      [
        "PATCH",
        "/calendar/v3/users/me/calendarList/team%40example.org",
        {},
        { hidden: true, summaryOverride: "Ours" },
      ],
      [
        "DELETE",
        "/calendar/v3/users/me/calendarList/team%40example.org",
        undefined,
        undefined,
      ],
    ]
  );
});

await test("sharing rules: list, read, share, change, stop; a rule id stays one part of the path", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) => {
      if (asked.method === "DELETE") {
        return "";
      }
      return asked.method === "GET" && asked.path.endsWith("/acl")
        ? { items: [rule], nextPageToken: "n" }
        : rule;
    })
  );
  const listed = await run(
    call(listRules, { calendar_id: "team@example.org", limit: 50 })
  );
  assert.ok(listed._tag === "Success");
  assert.deepEqual(listed.success, {
    next_page_token: "n",
    rules: [
      {
        id: "user:bo@example.com",
        role: "reader",
        scope_type: "user",
        scope_value: "bo@example.com",
      },
    ],
  });
  await run(call(getRule, { rule_id: "user:bo@example.com" }));
  await run(
    call(shareCalendar, {
      notify: false,
      role: "reader",
      scope_type: "user",
      scope_value: "bo@example.com",
    })
  );
  await run(
    call(updateRule, { role: "writer", rule_id: "user:bo@example.com" })
  );
  const stopped = await run(
    call(deleteRule, { rule_id: "user:bo@example.com" })
  );
  assert.ok(stopped._tag === "Success");
  assert.deepEqual(
    sent.map((each) => [each.method, each.path]),
    [
      ["GET", "/calendar/v3/calendars/team%40example.org/acl"],
      ["GET", "/calendar/v3/calendars/primary/acl/user%3Abo%40example.com"],
      ["POST", "/calendar/v3/calendars/primary/acl"],
      ["PATCH", "/calendar/v3/calendars/primary/acl/user%3Abo%40example.com"],
      ["DELETE", "/calendar/v3/calendars/primary/acl/user%3Abo%40example.com"],
    ]
  );
  assert.deepEqual(sent[2]?.body, {
    role: "reader",
    scope: { type: "user", value: "bo@example.com" },
  });
  assert.deepEqual(sent[2]?.query, { sendNotifications: "false" });
  assert.deepEqual(sent[3]?.body, { role: "writer" });
  const refused = await run(call(getRule, { rule_id: "../x" }));
  assert.ok(refused._tag === "Failure");
  assert.equal(sent.length, 5);
});

await test("colours by id, and the account's settings", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) => {
      if (asked.path === "/calendar/v3/colors") {
        // https://developers.google.com/workspace/calendar/api/v3/reference/colors#resource
        return {
          calendar: { "1": { background: "#ac725e", foreground: "#1d1d1d" } },
          event: { "1": { background: "#a4bdfc", foreground: "#1d1d1d" } },
          kind: "calendar#colors",
        };
      }
      if (asked.path === "/calendar/v3/users/me/settings") {
        return asked.query?.pageToken === undefined
          ? {
              items: [
                {
                  id: "timezone",
                  kind: "calendar#setting",
                  value: "America/Chicago",
                },
              ],
              nextPageToken: "p2",
            }
          : { items: [{ id: "weekStart", value: "1" }] };
      }
      return { id: "locale", value: "en" };
    })
  );
  const colors = await run(call(getColors, {}));
  assert.ok(colors._tag === "Success");
  assert.deepEqual(colors.success, {
    calendar: [{ background: "#ac725e", foreground: "#1d1d1d", id: "1" }],
    event: [{ background: "#a4bdfc", foreground: "#1d1d1d", id: "1" }],
  });
  const all = await run(call(listSettings, {}));
  assert.ok(all._tag === "Success");
  assert.deepEqual(all.success.settings, [
    { id: "timezone", value: "America/Chicago" },
    { id: "weekStart", value: "1" },
  ]);
  const one = await run(call(getSetting, { id: "locale" }));
  assert.ok(one._tag === "Success");
  assert.equal(sent.at(-1)?.path, "/calendar/v3/users/me/settings/locale");
});

await test("sharing puts the role on the wide event, never whom", async () => {
  const seen: WideEvent[] = [];
  const connect = serve(
    implement(request, (sent) =>
      Effect.sync(() => ({
        account: sent.account ?? "work",
        body: rule,
        status: 200,
      }))
    )
  );
  const layer = Layer.mergeAll(functions(), connect).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          seen.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    Effect.result(
      call(shareCalendar, {
        role: "reader",
        scope_type: "user",
        scope_value: "bo@example.com",
      })
    ).pipe(Effect.provide(layer))
  );
  await Effect.runPromise(
    waitFor("the share's wide event", () => seen.some((each) => "acl" in each))
  );
  assert.deepEqual(seen.find((each) => "acl" in each)?.acl, {
    role: "reader",
    scope_type: "user",
  });
  assert.ok(!JSON.stringify(seen).includes("bo@example.com"));
});
