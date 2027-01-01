// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. Every path starts with the site's
// cloud id; the generated functions build theirs from Atlassian's documents. Where the changes go,
// and what is looked up before them, is in approved.test.ts.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Option } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGetBlogPostById,
  apiGetPageContentPropertiesById,
  apiV1GetMacroBodyByMacroId,
  downloadAttachment,
  getBlogPost,
  getPage,
  listBlogPosts,
  listComments,
  listInlineComments,
  listPages,
  listSpaces,
  searchContent,
} from "../src/contracts.ts";
import { served } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const SITE = {
  id: "c0ffee00-0000-4000-8000-000000000001",
  name: "example",
  url: "https://example.atlassian.net",
};

// The site is found without a request, so what is sent is the function's own requests alone.
const functions = served.pipe(
  Layer.provide(
    Layer.mergeAll(
      settings.of({
        default_site: "",
        due_limit: 1000,
        event_accounts: [],
        event_attempts: 5,
        page_size: 25,
        poll_seconds: 60,
      }),
      Layer.succeed(
        SiteLookup,
        SiteLookup.of({
          list: () => Effect.succeed([SITE]),
          resolve: () => Effect.succeed({ account: "work", site: SITE }),
        })
      ),
      Layer.succeed(
        TenantLookup,
        TenantLookup.of({ cloudId: () => Effect.succeed(Option.some(SITE.id)) })
      )
    )
  )
);

const V1 = `/ex/confluence/${SITE.id}/wiki/rest/api`;
const V2 = `/ex/confluence/${SITE.id}/wiki/api/v2`;

const PAGE = {
  body: { storage: { value: "<p>Q3 plan/draft</p>" } },
  id: "123",
  spaceId: "98304",
  status: "current",
  title: "Q3 plan/draft",
  version: { number: 3 },
};

// What Confluence answers each request with, enough for a function to make its next one: a space
// key's id, a page with its body and version, an attachment's container (its ids hold a space,
// `/` and `+`, as an answer might), and a file's bytes as base64.
const bodyOf = ({ method, path }: Sent) => {
  if (path.endsWith("/spaces")) {
    return { results: [{ id: "98304", key: "ENG", name: "Engineering" }] };
  }
  if (path.endsWith("/download")) {
    return "aGk=";
  }
  if (path.includes("/attachments/")) {
    return { id: "att 456+1", pageId: "Q3 plan/draft", title: "notes.txt" };
  }
  if (path.endsWith("/child/attachment")) {
    return { results: [{ id: "att456", title: "notes.txt" }] };
  }
  if (/\/pages\/123\/(?:footer|inline)-comments$/u.test(path)) {
    return { results: [{ body: PAGE.body, id: "7 8/9" }] };
  }
  if (path.includes("comments") && method === "GET" && !/\d$/u.test(path)) {
    return { results: [] };
  }
  if (path.includes("comments")) {
    return { body: PAGE.body, id: "789", version: { number: 1 } };
  }
  if (/\/(?:pages|blogposts)$/u.test(path) && method === "GET") {
    return { results: [] };
  }
  if (path.endsWith("/search")) {
    return { results: [] };
  }
  return PAGE;
};

const answer = (sent: Sent): Answer => ({ body: bodyOf(sent), status: 200 });

const cases = [
  [
    "searching with CQL and a cursor",
    call(searchContent, {
      cql: 'title ~ "Q3 plan/draft" and creator = "a.b+c@example.com"',
      cursor: "a b+/=",
      limit: 10,
    }),
    [
      `GET ${V1}/search?cql=title+%7E+%22Q3+plan%2Fdraft%22+and+creator+%3D+%22a.b%2Bc%40example.com%22&cursor=a+b%2B%2F%3D&limit=10&next=true`,
    ],
  ],
  [
    "listing spaces by key",
    call(listSpaces, { keys: ["~ada_b-1", "ENG"] }),
    [`GET ${V2}/spaces?keys=%7Eada_b-1%2CENG&limit=25`],
  ],
  [
    "listing spaces by id and by key",
    call(listSpaces, { keys: ["98304", "ENG"] }),
    [`GET ${V2}/spaces?ids=98304&limit=1`, `GET ${V2}/spaces?keys=ENG&limit=1`],
  ],
  [
    "listing a space's pages, the space by key",
    call(listPages, { space: "ENG", title: "Q3 plan/draft" }),
    [
      `GET ${V2}/spaces?keys=ENG`,
      `GET ${V2}/pages?limit=25&space-id=98304&status=current&title=Q3+plan%2Fdraft`,
    ],
  ],
  [
    "listing a space's pages, the space by id",
    call(listPages, { cursor: "a b+/=", space: "98304" }),
    [
      `GET ${V2}/pages?cursor=a+b%2B%2F%3D&limit=25&space-id=98304&status=current`,
    ],
  ],
  [
    "getting a page",
    call(getPage, { id: "123" }),
    [`GET ${V2}/pages/123?body-format=storage`],
  ],
  [
    "listing a page's comments",
    call(listComments, { cursor: "a b+/=", id: "123" }),
    [
      `GET ${V2}/pages/123/footer-comments?body-format=storage&cursor=a+b%2B%2F%3D&limit=25`,
      `GET ${V2}/footer-comments/7%208%2F9/children?body-format=storage&limit=100`,
    ],
  ],
  [
    "listing a page's inline comments",
    call(listInlineComments, { id: "123", resolution: ["open", "resolved"] }),
    [
      `GET ${V2}/pages/123/inline-comments?body-format=storage&limit=25&resolution-status=open%2Cresolved`,
      `GET ${V2}/inline-comments/7%208%2F9/children?body-format=storage&limit=100`,
    ],
  ],
  [
    "listing a space's blog posts, the space by key",
    call(listBlogPosts, { space: "ENG", title: "Q3 plan/draft" }),
    [
      `GET ${V2}/spaces?keys=ENG`,
      `GET ${V2}/blogposts?limit=25&sort=-created-date&space-id=98304&status=current&title=Q3+plan%2Fdraft`,
    ],
  ],
  [
    "getting a blog post",
    call(getBlogPost, { id: "123" }),
    [`GET ${V2}/blogposts/123?body-format=storage`],
  ],
  [
    "downloading an attachment, its container and id as Confluence names them",
    call(downloadAttachment, { id: "456" }),
    [
      `GET ${V2}/attachments/att456`,
      `GET ${V1}/content/Q3%20plan%2Fdraft/child/attachment/att%20456%2B1/download`,
    ],
  ],
  [
    "downloading an attachment's earlier version",
    call(downloadAttachment, { id: "att456", version: 2 }),
    [
      `GET ${V2}/attachments/att456?version=2`,
      `GET ${V1}/content/Q3%20plan%2Fdraft/child/attachment/att%20456%2B1/download?version=2`,
    ],
  ],
  [
    "a generated v2 function, its path parameters named with a dash",
    call(apiGetPageContentPropertiesById, {
      "page-id": 123,
      "property-id": 456,
    }),
    [`GET ${V2}/pages/123/properties/456`],
  ],
  [
    "a generated v2 function with a repeated list",
    call(apiGetBlogPostById, { id: 123, status: ["current", "draft"] }),
    [`GET ${V2}/blogposts/123?status=current&status=draft`],
  ],
  [
    "a generated v1 function, its path ids holding a space, @, + and /",
    call(apiV1GetMacroBodyByMacroId, {
      id: "a.b+c@example.com",
      macroId: "Q3 plan/draft",
      version: 0,
    }),
    [
      `GET ${V1}/content/a.b%2Bc%40example.com/history/0/macro/id/Q3%20plan%2Fdraft`,
    ],
  ],
] as const;

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, answer);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
