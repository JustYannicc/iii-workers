// Tickets and their conversation: what is asked of connect, and what comes back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  createComment,
  createTicket,
  createUpload,
  downloadAttachment,
  getTicket,
  listComments,
  listTickets,
  ServiceRefused,
  UnexpectedAnswer,
  updateTicket,
} from "../src/contracts.ts";
import { ok, rawTicket, success, ticketSent, zendesk } from "./harness.ts";

await test("listing tickets pages by cursor, newest change first, with the pageSize setting", async () => {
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

await test("each account's tickets link to its own subdomain", async () => {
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

await test("a ticket comes back whole, with what Zendesk left out made explicit", async () => {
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

await test("a ticket Zendesk does not have is a ServiceRefused with Zendesk's reason", async () => {
  const { run } = zendesk({});
  const result = await run(call(getTicket, { id: 404 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(result.failure.status, 404);
});

await test("opening a ticket sends its first comment and only the fields given", async () => {
  const { run, sent } = zendesk({
    "POST /api/v2/tickets.json": ok({ ticket: rawTicket(8) }, 201),
  });
  success(
    await run(
      call(createTicket, {
        body: "It jams on every page.",
        priority: "high",
        requester: { email: "ada@example.com", name: "Ada" },
        subject: "Printer jam",
      })
    )
  );
  success(
    await run(
      call(createTicket, {
        body: "Again.",
        requester: 901,
        subject: "Printer jam",
      })
    )
  );
  assert.equal(ticketSent(sent[1]).requester_id, 901);
  assert.deepEqual(sent[0]?.body, {
    ticket: {
      comment: { body: "It jams on every page." },
      priority: "high",
      requester: { email: "ada@example.com", name: "Ada" },
      subject: "Printer jam",
    },
  });
});

await test("changing a ticket adds and removes tags, unassigns with null, and can refuse a stale change", async () => {
  const { run, sent } = zendesk({
    "PUT /api/v2/tickets/7.json": ok({ ticket: rawTicket(7) }),
  });
  success(
    await run(
      call(updateTicket, {
        add_tags: ["vip"],
        assignee_id: null,
        id: 7,
        remove_tags: ["hardware"],
        status: "pending",
        updated_at: "2026-12-02T10:00:00Z",
      })
    )
  );
  assert.deepEqual(sent[0]?.body, {
    ticket: {
      additional_tags: ["vip"],
      assignee_id: null,
      remove_tags: ["hardware"],
      safe_update: true,
      status: "pending",
      updated_stamp: "2026-12-02T10:00:00Z",
    },
  });
});

await test("the conversation comes oldest first unless asked, with each comment's files", async () => {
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

await test("a reply or a note is one update, with its status and files", async () => {
  const { run, sent } = zendesk({
    "PUT /api/v2/tickets/7.json": ok({ ticket: rawTicket(7) }),
  });
  success(
    await run(
      call(createComment, {
        body: "Fixed, closing.",
        public: true,
        status: "solved",
        ticket_id: 7,
        uploads: ["up1"],
      })
    )
  );
  assert.deepEqual(sent[0]?.body, {
    ticket: {
      comment: { body: "Fixed, closing.", public: true, uploads: ["up1"] },
      status: "solved",
    },
  });
});

await test("a file is read from Zendesk's file address, on the account's own subdomain", async () => {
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

await test("an upload sends the bytes as they are and gives back the token", async () => {
  const { run, sent } = zendesk({
    "POST /api/v2/uploads.json": ok(
      {
        upload: {
          attachment: {
            content_type: "text/plain",
            content_url:
              "https://acme.zendesk.com/attachments/token/U/?name=a.txt",
            file_name: "a.txt",
            id: 77,
            size: 2,
          },
          token: "up1",
        },
      },
      201
    ),
  });
  const upload = success(
    await run(
      call(createUpload, {
        base64: "aGk=",
        content_type: "text/plain",
        file_name: "a.txt",
      })
    )
  );
  assert.equal(upload.token, "up1");
  assert.equal(sent[0]?.body_base64, "aGk=");
  assert.equal(sent[0]?.content_type, "text/plain");
  assert.deepEqual(sent[0]?.query, { filename: "a.txt" });
});
