// Where each function whose path is a template sends its requests, as connect fills the template:
// the exact method, path and query of every request, follow-ups included, through connect's stand-in.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import type { Effect } from "effect";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  apiRead,
  apiWrite,
  applyMacro,
  createComment,
  downloadAttachment,
  getTicket,
  getUser,
  listComments,
  updateTicket,
  viewTickets,
} from "../src/contracts.ts";
import {
  deleteApiToken,
  deleteOAuthClient,
  revokeOAuthToken,
  updateApiToken,
  updateOAuthClient,
} from "../src/credential-contracts.ts";
import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { rawTicket } from "./harness.ts";

const served = serve(...functions).pipe(
  Layer.provide(settings.of({ pageSize: 25 }))
);

// A file's address as Zendesk gives it: attachment 31's ends in a slash, 32's does not; its name,
// in the query, holds a space, a slash, a plus and an @.
const FILE_NAME = "?name=Q3%20plan%2Fdraft%20%40a%2Bb.png";
const fileUrl = (id: string) =>
  id === "31"
    ? `https://help.example.com/attachments/token/T0k3n/${FILE_NAME}`
    : `https://acme.zendesk.com/attachments/token/T0k3n${FILE_NAME}`;

// Zendesk's answer to every request: bytes for a file, else one body that holds what each
// function reads (a ticket, a page, a user, a macro's outcome, an attachment's record, a token, a
// client), so every function goes on to its follow-up requests.
const answer = (sent: Sent): Answer => {
  if (sent.path.startsWith("/attachments/")) {
    return { body: "iVBORw==", content_type: "image/png", status: 200 };
  }
  const attachment =
    /^\/api\/v2\/attachments\/(?<id>\d+)\.json$/u.exec(sent.path)?.groups?.id ??
    "31";
  return {
    body: {
      api_token: { active: false, description: "Reporting", id: 41 },
      attachment: {
        content_url: fileUrl(attachment),
        id: Number(attachment),
      },
      client: { id: 52, identifier: "reporting", name: "Reporting" },
      comments: [],
      meta: { after_cursor: null, has_more: false },
      result: { comment: null, ticket: { status: "solved" } },
      ticket: rawTicket(12_345),
      tickets: [],
      user: {
        created_at: "2026-12-01T09:00:00Z",
        id: 901,
        name: "Ada",
        role: "end-user",
      },
    },
    status: 200,
  };
};

type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  [
    "getting a ticket",
    call(getTicket, { account: "work", id: 12_345 }),
    ["GET /api/v2/tickets/12345.json"],
  ],
  [
    "changing a ticket",
    call(updateTicket, { account: "work", id: 12_345, status: "pending" }),
    ["PUT /api/v2/tickets/12345.json"],
  ],
  [
    "listing a ticket's comments",
    call(listComments, { account: "work", ticket_id: 12_345 }),
    [
      "GET /api/v2/tickets/12345/comments.json?page%5Bsize%5D=25&sort=created_at",
    ],
  ],
  [
    "listing a ticket's next comments, newest first",
    call(listComments, {
      account: "work",
      cursor: "eyJvIjoiMSJ9",
      newest_first: true,
      size: 5,
      ticket_id: 12_345,
    }),
    [
      "GET /api/v2/tickets/12345/comments.json?page%5Bafter%5D=eyJvIjoiMSJ9&page%5Bsize%5D=5&sort=-created_at",
    ],
  ],
  [
    "commenting on a ticket",
    call(createComment, {
      account: "work",
      body: "Fixed: a.b+c@example.com, see Q3 plan/draft",
      public: true,
      ticket_id: 12_345,
    }),
    ["PUT /api/v2/tickets/12345.json"],
  ],
  [
    "downloading an attachment whose file address ends in a slash",
    call(downloadAttachment, { account: "work", id: 31 }),
    [
      "GET /api/v2/attachments/31.json",
      "GET /attachments/token/T0k3n/?name=Q3+plan%2Fdraft+%40a%2Bb.png",
    ],
  ],
  [
    "downloading an attachment whose file address has no trailing slash",
    call(downloadAttachment, { account: "work", id: 32 }),
    [
      "GET /api/v2/attachments/32.json",
      "GET /attachments/token/T0k3n?name=Q3+plan%2Fdraft+%40a%2Bb.png",
    ],
  ],
  [
    "applying a macro: the ticket read, the macro worked out, the ticket saved",
    call(applyMacro, { account: "work", id: 678, ticket_id: 12_345 }),
    [
      "GET /api/v2/tickets/12345.json",
      "GET /api/v2/tickets/12345/macros/678/apply.json",
      "PUT /api/v2/tickets/12345.json",
    ],
  ],
  [
    "getting a user",
    call(getUser, { account: "work", id: 901 }),
    ["GET /api/v2/users/901.json"],
  ],
  [
    "listing a view's tickets",
    call(viewTickets, { account: "work", id: 360_001 }),
    ["GET /api/v2/views/360001/tickets.json?page%5Bsize%5D=25"],
  ],
  [
    "listing a view's next tickets",
    call(viewTickets, {
      account: "work",
      cursor: "eyJvIjoiMiJ9",
      id: 360_001,
      size: 10,
    }),
    [
      "GET /api/v2/views/360001/tickets.json?page%5Bafter%5D=eyJvIjoiMiJ9&page%5Bsize%5D=10",
    ],
  ],
  [
    "reading any API path",
    call(apiRead, {
      account: "work",
      path: "/api/v2/users/search.json",
      query: { query: "email:a.b+c@example.com" },
    }),
    ["GET /api/v2/users/search.json?query=email%3Aa.b%2Bc%40example.com"],
  ],
  [
    "reading a nested API path with dots in a segment",
    call(apiRead, {
      account: "work",
      path: "/api/v2/organizations/12/organization_fields.v2.json",
    }),
    ["GET /api/v2/organizations/12/organization_fields.v2.json"],
  ],
  [
    "writing to any API path",
    call(apiWrite, {
      account: "work",
      body: { organization: { notes: "Q3 plan/draft" } },
      method: "PUT",
      path: "/api/v2/organizations/12.json",
    }),
    ["PUT /api/v2/organizations/12.json"],
  ],
  [
    "deleting at any API path",
    call(apiWrite, {
      account: "work",
      method: "DELETE",
      path: "/api/v2/tickets/12345/tags.json",
      query: { tags: "a b,c+d" },
    }),
    ["DELETE /api/v2/tickets/12345/tags.json?tags=a+b%2Cc%2Bd"],
  ],
  [
    "deleting an API token: turned off, then removed",
    call(deleteApiToken, { account: "work", id: 41 }),
    ["PUT /api/v2/api_tokens/41.json", "DELETE /api/v2/api_tokens/41.json"],
  ],
  [
    "changing an API token",
    call(updateApiToken, { account: "work", active: false, id: 41 }),
    ["PUT /api/v2/api_tokens/41.json"],
  ],
  [
    "deleting an OAuth client",
    call(deleteOAuthClient, { account: "work", id: 52 }),
    ["DELETE /api/v2/oauth/clients/52.json"],
  ],
  [
    "changing an OAuth client",
    call(updateOAuthClient, { account: "work", id: 52, name: "Q3 plan/draft" }),
    ["PUT /api/v2/oauth/clients/52.json"],
  ],
  [
    "revoking an OAuth token",
    call(revokeOAuthToken, { account: "work", id: 63 }),
    ["DELETE /api/v2/oauth/tokens/63.json"],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(served, answer, {
      account: { site: "acme" },
      service: service.service,
    });
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
