// Search, views, people, fields, macros and the rest of the API.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiRead,
  apiWrite,
  getMe,
  getUser,
  listMacros,
  listTicketFields,
  listViews,
  search,
  viewTickets,
  previewMacro,
} from "../src/contracts.ts";
import { ok, rawTicket, success, zendesk } from "./harness.ts";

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

test("who the account is, and any user, come back with what agents see", async () => {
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

test("search pages by number and links tickets", async () => {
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

test("views are read across Zendesk's pages, and a view's tickets by cursor", async () => {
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

test("ticket fields say which are Zendesk's own and what a drop-down takes", async () => {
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

test("any other read is reached under /api/v2 only", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/organizations/12.json": ok({ organization: { id: 12 } }),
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
  assert.equal(sent.length, 1);
});

test("search offers no page past Zendesk's thousandth result", async () => {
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

test("a configuration list cut short says so", async () => {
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

test("paths that mint or show Zendesk credentials are refused, and credential fields never come back", async () => {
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

test("Zendesk's own drop-downs list their choices too", async () => {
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

test("credentials in Zendesk's answers are blanked, where Zendesk uses each field for one", async () => {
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

test("a macro's comment inside the ticket is read too, and a list of macros says whether it is whole", async () => {
  const { run } = zendesk({
    "GET /api/v2/macros/3.json": ok({
      macro: { actions: [], id: 3, title: "Assign" },
    }),
    "GET /api/v2/macros/3/attachments.json": ok({ macro_attachments: [] }),
    "GET /api/v2/macros/active.json": ok({
      macros: [{ description: "", id: 3, title: "Assign" }],
      next_page: null,
    }),
    "GET /api/v2/tickets/7.json": ok({ ticket: rawTicket(7) }),
    "GET /api/v2/tickets/7/macros/3/apply.json": ok({
      result: {
        ticket: {
          ...rawTicket(7),
          comment: { body: "Assigned to you.", public: false },
          status: "pending",
        },
      },
    }),
    "GET /api/v2/users/show_many.json": ok({
      users: [{ email: "ada@example.com", id: 901, name: "Ada" }],
    }),
  });
  const { macros } = success(await run(call(listMacros, {})));
  assert.deepEqual(macros, [{ description: null, id: 3, title: "Assign" }]);
  const preview = success(
    await run(call(previewMacro, { id: 3, ticket_id: 7 }))
  );
  assert.deepEqual(preview.comment, {
    files: [],
    formatted: false,
    public: false,
    text: "Assigned to you.",
    uploads: [],
  });
  assert.deepEqual(preview.changes, ['status "pending"']);
});

test("zendesk::api::write takes only the writes whose effect is known, each in its one form", async () => {
  const { run, sent } = zendesk({});
  const writes = [
    {
      fields: { password: "x" },
      method: "PUT",
      path: "/api/v2/users/9/password",
    },
    { method: "POST", path: "/api/v2/users" },
    { method: "POST", path: "/api/v2/webhooks" },
    { method: "PUT", path: "/api/v2/triggers/5" },
    { method: "POST", path: "/api/v2/API_TOKENS" },
    { method: "DELETE", path: "/api/v2/deleted_tickets/7" },
    { method: "PUT", path: "/api/v2/tickets/7/mark_as_spam" },
    { method: "DELETE", now: { ticket: "x" }, path: "/api/v2/tickets/7.json" },
    { method: "DELETE", now: { ticket: "x" }, path: "/api/v2/tickets/07" },
    { method: "DELETE", path: "/api/v2/tickets/7" },
    {
      fields: { name: "x", ticket_restriction: "organization" },
      method: "PUT",
      now: { organization: "Support" },
      path: "/api/v2/organizations/12",
    },
  ] as const;
  const results = await Promise.all(
    writes.map(async (write) => await run(call(apiWrite, write)))
  );
  for (const [at, result] of results.entries()) {
    assert.ok(result._tag === "Failure", JSON.stringify(writes[at]));
    assert.match(
      JSON.stringify(result.failure),
      /knows the effect of|use zendesk::|give now|takes no field|without \.json/u
    );
  }
  assert.equal(sent.length, 0);
});

test("what a macro sets by number is named in the preview: brand, form, status, group, agent and field", async () => {
  const named = {
    "GET /api/v2/brands/61.json": ok({ brand: { id: 61, name: "Acme" } }),
    "GET /api/v2/custom_statuses/62.json": ok({
      custom_status: {
        agent_label: "Waiting for parts",
        id: 62,
        status_category: "hold",
      },
    }),
    "GET /api/v2/groups/64.json": ok({ group: { id: 64, name: "Repairs" } }),
    "GET /api/v2/ticket_fields/65.json": ok({
      ticket_field: { id: 65, title: "Plan" },
    }),
    "GET /api/v2/ticket_forms/63.json": ok({
      ticket_form: { id: 63, name: "Fault" },
    }),
  };
  const { run } = zendesk({
    ...named,
    "GET /api/v2/macros/3.json": ok({
      macro: { actions: [], id: 3, title: "Repair" },
    }),
    "GET /api/v2/macros/3/attachments.json": ok({ macro_attachments: [] }),
    "GET /api/v2/tickets/7.json": ok({ ticket: rawTicket(7) }),
    "GET /api/v2/tickets/7/macros/3/apply.json": ok({
      result: {
        ticket: {
          ...rawTicket(7),
          assignee_id: 42,
          brand_id: 61,
          custom_fields: [{ id: 65, value: "gold" }],
          custom_status_id: 62,
          group_id: 64,
          tags: [],
          ticket_form_id: 63,
        },
      },
    }),
    "GET /api/v2/users/show_many.json": (sent) =>
      ok({
        users: [
          sent.query?.ids === "42"
            ? { email: "cy@example.com", id: 42, name: "Cy" }
            : { email: "ada@example.com", id: 901, name: "Ada" },
        ],
      }),
  });
  const preview = success(
    await run(call(previewMacro, { id: 3, ticket_id: 7 }))
  );
  assert.equal(preview.comment, null);
  assert.deepEqual(preview.changes.toSorted(), [
    '"Plan" (65) "gold"',
    'assignee "cy@example.com"',
    'brand "Acme" (61)',
    'custom status "Waiting for parts" (62)',
    'form "Fault" (63)',
    'group "Repairs" (64)',
    'take off tags "hardware"',
  ]);
});
