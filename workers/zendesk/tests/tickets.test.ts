// Tickets and their conversation: what is asked of connect, and what comes back.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  downloadAttachment,
  getTicket,
  listComments,
  listTickets,
  ServiceRefused,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import { ok, rawTicket, success, zendesk } from "./harness.ts";

test("listing tickets pages by cursor, newest change first, with the pageSize setting", async () => {
  const { run, sent } = zendesk(
    {
      "GET /api/v2/tickets.json": ok({
        meta: { after_cursor: "abc", has_more: true },
        tickets: [rawTicket(7)],
      }),
    },
    { pageSize: 10 }
  );
  const page = success(await run(call(listTickets, { account: "work" })));
  assert.deepEqual(sent[0]?.query, { "page[size]": "10", sort: "-updated_at" });
  assert.equal(page.next, "abc");
  assert.deepEqual(page.tickets[0], {
    assignee_id: null,
    created_at: "2026-12-01T09:00:00Z",
    group_id: 360,
    id: 7,
    link: "https://acme.zendesk.com/agent/tickets/7",
    organization_id: null,
    priority: "high",
    requester_id: 901,
    status: "open",
    subject: "Printer jam",
    tags: ["hardware"],
    type: null,
    updated_at: "2026-12-02T10:00:00Z",
  });

  const last = zendesk({
    "GET /api/v2/tickets.json": ok({
      meta: { after_cursor: "zzz", has_more: false },
      tickets: [],
    }),
  });
  const end = success(
    await last.run(call(listTickets, { cursor: "abc", size: 5, sort: "id" }))
  );
  assert.deepEqual(last.sent[0]?.query, {
    "page[after]": "abc",
    "page[size]": "5",
    sort: "id",
  });
  assert.equal(end.next, null);
});

test("each account's tickets link to its own subdomain", async () => {
  const links = await Promise.all(
    ["acme", "globex"].map(async (site) => {
      const { run } = zendesk(
        { "GET /api/v2/tickets/7.json": ok({ ticket: rawTicket(7, site) }) },
        { site }
      );
      return success(await run(call(getTicket, { id: 7 }))).link;
    })
  );
  assert.deepEqual(links, [
    "https://acme.zendesk.com/agent/tickets/7",
    "https://globex.zendesk.com/agent/tickets/7",
  ]);
});

test("a ticket comes back whole, with what Zendesk left out made explicit", async () => {
  const { run } = zendesk({
    "GET /api/v2/tickets/7.json": ok({
      ticket: rawTicket(7, "acme", {
        custom_fields: [{ id: 55, value: "gold" }],
        subject: null,
      }),
    }),
  });
  const ticket = success(await run(call(getTicket, { id: 7 })));
  assert.equal(ticket.subject, "");
  assert.equal(ticket.channel, "email");
  assert.equal(ticket.description, "The printer is jammed.");
  assert.deepEqual(ticket.custom_fields, [{ id: 55, value: "gold" }]);
  assert.deepEqual(ticket.collaborator_ids, []);
  assert.equal(ticket.due_at, null);
});

test("a ticket Zendesk does not have is a ServiceRefused with Zendesk's reason", async () => {
  const { run } = zendesk({});
  const result = await run(call(getTicket, { id: 404 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 404);
});

test("the conversation comes oldest first unless asked, with each comment's files", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/tickets/7/comments.json": ok({
      comments: [
        {
          attachments: [
            {
              content_type: "image/png",
              content_url:
                "https://acme.zendesk.com/attachments/token/T0K/?name=jam.png",
              file_name: "jam.png",
              id: 31,
              size: 2048,
            },
          ],
          author_id: 901,
          body: "It jams.",
          created_at: "2026-12-01T09:00:00Z",
          html_body: "<p>It jams.</p>",
          id: 1001,
          public: true,
        },
        {
          attachments: [],
          author_id: 42,
          body: "Known issue.",
          created_at: "2026-12-01T10:00:00Z",
          id: 1002,
          public: false,
        },
      ],
      meta: { after_cursor: null, has_more: false },
    }),
  });
  const page = success(await run(call(listComments, { ticket_id: 7 })));
  assert.equal(sent[0]?.query?.sort, "created_at");
  assert.equal(page.next, null);
  assert.deepEqual(page.comments[0]?.attachments, [
    { content_type: "image/png", file_name: "jam.png", id: 31, size: 2048 },
  ]);
  assert.equal(page.comments[1]?.public, false);

  success(await run(call(listComments, { newest_first: true, ticket_id: 7 })));
  assert.equal(sent[1]?.query?.sort, "-created_at");
});

test("a file is read from Zendesk's file address, on the account's own subdomain", async () => {
  const { run, sent } = zendesk({
    "GET /api/v2/attachments/31.json": ok({
      attachment: {
        content_type: "image/png",
        content_url:
          "https://help.example.com/attachments/token/T0K/?name=jam.png",
        file_name: "jam.png",
        id: 31,
        size: 4,
      },
    }),
    "GET /attachments/token/T0K/": {
      body: "iVBORw==",
      content_type: "application/octet-stream",
      status: 200,
    },
  });
  const file = success(await run(call(downloadAttachment, { id: 31 })));
  assert.deepEqual(sent[1], {
    accept: "*/*",
    answer: "base64",
    method: "GET",
    path: "/attachments/token/T0K/",
    query: { name: "jam.png" },
    service: "zendesk",
  });
  assert.equal(file.base64, "iVBORw==");
  assert.equal(file.content_type, "image/png");

  const odd = zendesk({
    "GET /api/v2/attachments/31.json": ok({
      attachment: {
        content_url: "https://acme.zendesk.com/api/v2/users.json",
        id: 31,
      },
    }),
  });
  const refused = await odd.run(call(downloadAttachment, { id: 31 }));
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof UnexpectedAnswer
  );
  assert.equal(odd.sent.length, 1);
});
