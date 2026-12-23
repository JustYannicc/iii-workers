// Calendars, the calendar list, sharing rules, colours and settings, against a stand-in for
// connect: what is sent to Google Calendar and what comes back.
import assert from "node:assert/strict";

import { request } from "connect/contracts";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  addListEntry,
  createCalendar,
  getCalendar,
  getColors,
  getListEntry,
  getRule,
  getSetting,
  listRules,
  listSettings,
  removeListEntry,
  shareCalendar,
  updateCalendar,
  updateListEntry,
  updateRule,
} from "../src/contracts.ts";
import { allowed, FROM_HARNESS, gated, once } from "./approvals.ts";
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

test("a calendar is read, made and changed", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) => (asked.path.endsWith("/acl") ? { items: [] } : team))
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
    labels_known: false,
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
  assert.deepEqual(byPath("/calendar/v3/calendars/team%40example.org")?.body, {
    description: "Ours",
  });
});

test("the calendar list: read one entry, add, change and remove, colours as #rrggbb", async () => {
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
    calendar_name: "Team",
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
      .filter(({ method }) => method !== "GET")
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

test("sharing rules: listed and read; a rule id stays one part of the path", async () => {
  const { run, sent } = withConnect(
    functions(),
    google((asked) =>
      asked.path.endsWith("/acl") ? { items: [rule], nextPageToken: "n" } : rule
    )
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
  const refused = await run(call(getRule, { rule_id: "../x" }));
  assert.ok(refused._tag === "Failure");
  assert.deepEqual(
    sent.map((each) => [each.method, each.path]),
    [
      ["GET", "/calendar/v3/calendars/team%40example.org/acl"],
      ["GET", "/calendar/v3/calendars/primary/acl/user%3Abo%40example.com"],
    ]
  );
});

const named = ({ path }: { readonly path: string }) =>
  path.includes("/acl") ? rule : team;

test("sharing sends the role, whom it is for, and whether Google mails them", async () => {
  const { changes } = await allowed(
    shareCalendar,
    {
      calendar_name: "Team",
      notify: false,
      role: "reader",
      scope_type: "user",
      scope_value: "bo@example.com",
    },
    named
  );
  assert.deepEqual(changes[0]?.body, {
    role: "reader",
    scope: { type: "user", value: "bo@example.com" },
  });
  assert.deepEqual(changes[0]?.query, { sendNotifications: "false" });
  const changed = await allowed(
    updateRule,
    {
      calendar_name: "Team",
      role: "writer",
      role_now: "reader",
      rule_id: "user:bo@example.com",
    },
    named
  );
  assert.deepEqual(changed.changes[0]?.body, { role: "writer" });
});

test("colours by id, and the account's settings", async () => {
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

test("sharing puts the role on the wide event, never whom", async () => {
  const seen: WideEvent[] = [];
  const connect = serve(
    implement(request, (sent) =>
      Effect.sync(() => ({
        account: sent.account ?? "work",
        body: sent.path.includes("/acl") ? rule : team,
        status: 200,
      }))
    )
  );
  const layer = Layer.mergeAll(functions(), connect, gated).pipe(
    Layer.provideMerge(
      testLayer({
        ...FROM_HARNESS,
        onEvent: (event) => {
          seen.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    Effect.result(
      once(shareCalendar, {
        calendar_name: "Team",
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
