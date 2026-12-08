// Search, views, people, fields, macros and the rest of the API.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  apiRead,
  apiWrite,
  applyMacro,
  getMe,
  getUser,
  listMacros,
  listTicketFields,
  listViews,
  NotOffered,
  search,
  viewTickets,
} from "../src/contracts.ts";
import { ok, rawTicket, success, ticketSent, zendesk } from "./harness.ts";

const rawUser = {
  created_at: "2025-01-01T00:00:00Z",
  email: "ada@example.com",
  id: 901,
  name: "Ada",
  notes: "",
  organization_id: 12,
  phone: null,
  role: "end-user",
  suspended: false,
  tags: [],
  time_zone: "London",
};

await test("who the account is, and any user, come back with what agents see", async () => {
  const { run } = zendesk({
    "GET /api/v2/users/901.json": ok({ user: rawUser }),
    "GET /api/v2/users/me.json": ok({
      user: { ...rawUser, id: 42, name: "Agent", role: "agent" },
    }),
  });
  const me = success(await run(call(getMe, {})));
  assert.equal(me.role, "agent");
  const user = success(await run(call(getUser, { id: 901 })));
  assert.equal(user.email, "ada@example.com");
  assert.equal(user.notes, null);
  assert.equal(user.last_login_at, null);
});

await test("search pages by number and links tickets", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/search.json": ok({
      count: 30,
      next_page: "https://acme.zendesk.com/api/v2/search.json?page=3",
      results: [
        { ...rawTicket(7), result_type: "ticket" },
        {
          id: 901,
          name: "Ada",
          result_type: "user",
          url: "https://acme.zendesk.com/api/v2/users/901.json",
        },
      ],
    }),
  });
  const found = success(
    await run(
      call(search, {
        page: 2,
        query: "status<solved assignee:me",
        sort_by: "updated_at",
      })
    )
  );
  assert.deepEqual(sent[0]?.query, {
    page: "2",
    per_page: "25",
    query: "status<solved assignee:me",
    sort_by: "updated_at",
  });
  assert.equal(found.next_page, 3);
  assert.equal(
    found.results[0]?.link,
    "https://acme.zendesk.com/agent/tickets/7"
  );
  assert.deepEqual(found.results[1], {
    created_at: null,
    id: 901,
    link: null,
    status: null,
    title: "Ada",
    type: "user",
    updated_at: null,
  });
});

await test("views are read across Zendesk's pages, and a view's tickets by cursor", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/views/50/tickets.json": ok({
      meta: { after_cursor: "c2", has_more: true },
      tickets: [rawTicket(7)],
    }),
    "GET /api/v2/views/active.json": (request) =>
      request.query?.page === "1"
        ? ok({
            next_page:
              "https://acme.zendesk.com/api/v2/views/active.json?page=2",
            views: [{ id: 50, restriction: null, title: "Open tickets" }],
          })
        : ok({
            next_page: null,
            views: [
              { id: 51, restriction: { id: 42, type: "User" }, title: "Mine" },
            ],
          }),
  });
  const { views } = success(await run(call(listViews, {})));
  assert.deepEqual(views, [
    { id: 50, personal: false, title: "Open tickets" },
    { id: 51, personal: true, title: "Mine" },
  ]);
  assert.equal(sent.length, 2);
  const page = success(await run(call(viewTickets, { id: 50, size: 50 })));
  assert.equal(page.next, "c2");
  assert.deepEqual(sent[2]?.query, { "page[size]": "50" });
});

await test("ticket fields say which are Zendesk's own and what a drop-down takes", async () => {
  const { run } = zendesk({
    "GET /api/v2/ticket_fields.json": ok({
      next_page: null,
      ticket_fields: [
        {
          active: true,
          id: 1,
          removable: false,
          title: "Subject",
          type: "subject",
        },
        {
          active: true,
          custom_field_options: [{ id: 9, name: "Gold", value: "gold" }],
          description: "Support plan",
          id: 55,
          removable: true,
          required: true,
          title: "Plan",
          type: "tagger",
        },
      ],
    }),
  });
  const { fields } = success(await run(call(listTicketFields, {})));
  assert.equal(fields[0]?.system, true);
  assert.deepEqual(fields[1], {
    active: true,
    description: "Support plan",
    id: 55,
    options: [{ name: "Gold", value: "gold" }],
    required: true,
    system: false,
    title: "Plan",
    type: "tagger",
  });
});

await test("applying a macro saves what it changes and its comment, against the time the ticket was read", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/tickets/7.json": ok({ ticket: rawTicket(7) }),
    "GET /api/v2/macros/active.json": ok({
      macros: [{ description: "", id: 3, title: "Close and thank" }],
      next_page: null,
    }),
    "GET /api/v2/tickets/7/macros/3/apply.json": ok({
      result: {
        comment: {
          body: "Thanks!",
          html_body: "<p>Thanks!</p>",
          public: true,
          uploads: ["macro-file"],
        },
        ticket: {
          ...rawTicket(7),
          email_cc_ids: [77],
          requester_id: 901,
          status: "solved",
          tags: ["hardware", "thanked"],
        },
      },
    }),
    "PUT /api/v2/tickets/7.json": ok({ ticket: rawTicket(7) }),
  });
  const { macros } = success(await run(call(listMacros, {})));
  assert.deepEqual(macros, [
    { description: null, id: 3, title: "Close and thank" },
  ]);
  success(await run(call(applyMacro, { id: 3, ticket_id: 7 })));
  assert.deepEqual(sent[3]?.body, {
    ticket: {
      assignee_id: null,
      comment: {
        html_body: "<p>Thanks!</p>",
        public: true,
        uploads: ["macro-file"],
      },
      email_cc_ids: [77],
      group_id: 360,
      priority: "high",
      safe_update: true,
      status: "solved",
      subject: "Printer jam",
      tags: ["hardware", "thanked"],
      type: null,
      updated_stamp: "2026-12-02T10:00:00Z",
    },
  });
});

await test("the rest of the API is reached under /api/v2 only, reads apart from writes", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/organizations/12.json": ok({ organization: { id: 12 } }),
    "POST /api/v2/tickets/7/merge.json": ok({ job_status: { id: "j1" } }),
  });
  const read = success(
    await run(
      call(apiRead, {
        path: "/api/v2/organizations/12.json",
        query: { include: "x" },
      })
    )
  );
  assert.deepEqual(read.body, { organization: { id: 12 } });
  assert.deepEqual(sent[0]?.query, { include: "x" });

  const written = success(
    await run(
      call(apiWrite, {
        body: { ids: [8] },
        method: "POST",
        path: "/api/v2/tickets/7/merge.json",
      })
    )
  );
  assert.deepEqual(written.body, { job_status: { id: "j1" } });
  assert.deepEqual(sent[1]?.body, { ids: [8] });

  const refused = await Promise.all(
    [
      "/oauth/tokens",
      "/api/v2/../oauth/tokens",
      "/api/v2/tickets/..",
      "/api/v2//tickets",
      "/api/v2/tickets?x=1",
      "https://elsewhere.example.com/api/v2/tickets",
    ].map(async (path) => {
      const result = await run(call(apiRead, { path }));
      return result._tag;
    })
  );
  assert.deepEqual(new Set(refused), new Set(["Failure"]));
  assert.equal(sent.length, 2);
});

await test("a macro's comment inside the ticket is sent too, and the ticket's time is read before the macro", async () => {
  const { updated_at: _stamp, ...after } = rawTicket(7);
  const { run, sent } = zendesk({
    "GET /api/v2/tickets/7.json": ok({ ticket: rawTicket(7) }),
    "GET /api/v2/tickets/7/macros/3/apply.json": ok({
      result: {
        ticket: {
          ...after,
          comment: { body: "Assigned to you.", public: false },
          status: "pending",
        },
      },
    }),
    "PUT /api/v2/tickets/7.json": ok({ ticket: rawTicket(7) }),
  });
  success(await run(call(applyMacro, { id: 3, ticket_id: 7 })));
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    [
      "GET /api/v2/tickets/7.json",
      "GET /api/v2/tickets/7/macros/3/apply.json",
      "PUT /api/v2/tickets/7.json",
    ]
  );
  assert.deepEqual(ticketSent(sent[2]).comment, {
    body: "Assigned to you.",
    public: false,
  });
  assert.equal(ticketSent(sent[2]).updated_stamp, "2026-12-02T10:00:00Z");
});

await test("search offers no page past Zendesk's thousandth result", async () => {
  const { run } = zendesk({
    "GET /api/v2/search.json": ok({
      count: 5000,
      next_page: "https://acme.zendesk.com/api/v2/search.json?page=41",
      results: [],
    }),
  });
  const found = success(
    await run(call(search, { page: 40, query: "printer" }))
  );
  assert.equal(found.next_page, null);
});

await test("a configuration list cut short says so", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/macros/active.json": (request) =>
      ok({
        macros: [{ id: Number(request.query?.page), title: "m" }],
        next_page:
          "https://acme.zendesk.com/api/v2/macros/active.json?page=next",
      }),
  });
  const listed = success(await run(call(listMacros, {})));
  assert.equal(listed.complete, false);
  assert.equal(listed.macros.length, 20);
  assert.equal(sent.length, 20);
});

await test("paths that mint or show Zendesk credentials are refused, and credential fields never come back", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/targets/5.json": ok({
      target: { id: 5, signing_secret: { secret: "s3cr3t" } },
    }),
  });
  const refused = await Promise.all(
    [
      "/api/v2/api_tokens.json",
      "/api/v2/oauth/clients.json",
      "/api/v2/oauth/tokens/current.json",
      "/api/v2/webhooks/01H/signing_secret",
    ].map(async (path) => {
      const result = await run(call(apiRead, { path }));
      return result._tag;
    })
  );
  assert.deepEqual(new Set(refused), new Set(["Failure"]));
  assert.equal(sent.length, 0);
  const found = success(
    await run(call(apiRead, { path: "/api/v2/targets/5.json" }))
  );
  assert.deepEqual(found.body, {
    target: { id: 5, signing_secret: { secret: "[withheld]" } },
  });
});

await test("Zendesk's own drop-downs list their choices too", async () => {
  const { run } = zendesk({
    "GET /api/v2/ticket_fields.json": ok({
      next_page: null,
      ticket_fields: [
        {
          active: true,
          id: 2,
          removable: false,
          system_field_options: [{ name: "Urgent", value: "urgent" }],
          title: "Priority",
          type: "priority",
        },
      ],
    }),
  });
  const { fields } = success(await run(call(listTicketFields, {})));
  assert.deepEqual(fields[0]?.options, [{ name: "Urgent", value: "urgent" }]);
});

await test("no credential goes out through zendesk::api::write: password paths and credential fields refuse", async () => {
  const { run, sent } = zendesk({});
  const writes = [
    {
      body: { password: "x" },
      method: "PUT",
      path: "/api/v2/users/9/password.json",
    },
    {
      body: { user: { email: "a@example.com", password: "x" } },
      method: "POST",
      path: "/api/v2/users.json",
    },
    {
      body: { users: [{ id: 9, password: "x" }] },
      method: "PUT",
      path: "/api/v2/users/update_many.json",
    },
    {
      body: {
        webhook: {
          authentication: { data: { token: "x" }, type: "bearer_token" },
          endpoint: "https://example.com/hook",
        },
      },
      method: "POST",
      path: "/api/v2/webhooks",
    },
    {
      body: { target: { password: "x", type: "http_target" } },
      method: "POST",
      path: "/api/v2/targets.json",
    },
    { body: {}, method: "POST", path: "/api/v2/API_TOKENS.json" },
  ] as const;
  const results = await Promise.all(
    writes.map(async (write) => await run(call(apiWrite, write)))
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      JSON.stringify(result)
    );
  }
  assert.equal(sent.length, 0);
});

await test("credentials in Zendesk's answers are blanked, where Zendesk uses each field for one", async () => {
  const { run } = zendesk({
    "GET /api/v2/targets.json": ok({
      targets: [
        {
          id: 1,
          password: "p",
          token: "t",
          type: "http_target",
          username: "u",
        },
      ],
    }),
    "GET /api/v2/webhooks/01H": ok({
      webhook: {
        authentication: {
          add_position: "header",
          data: { token: "t" },
          type: "bearer_token",
        },
        id: "01H",
      },
    }),
  });
  const targets = success(
    await run(call(apiRead, { path: "/api/v2/targets.json" }))
  );
  assert.deepEqual(targets.body, {
    targets: [
      {
        id: 1,
        password: "[withheld]",
        token: "[withheld]",
        type: "http_target",
        username: "u",
      },
    ],
  });
  const hook = success(
    await run(call(apiRead, { path: "/api/v2/webhooks/01H" }))
  );
  assert.deepEqual(hook.body, {
    webhook: {
      authentication: {
        add_position: "header",
        data: "[withheld]",
        type: "bearer_token",
      },
      id: "01H",
    },
  });
});
