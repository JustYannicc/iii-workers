// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. Every path starts with the site's
// cloud id; the generated functions build theirs from Atlassian's documents.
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
  createBlogPost,
  createComment,
  createInlineComment,
  createPage,
  deletePage,
  downloadAttachment,
  getBlogPost,
  getPage,
  listBlogPosts,
  listComments,
  listInlineComments,
  listPages,
  listSpaces,
  resolveInlineComment,
  searchContent,
  updateBlogPost,
  updatePage,
  uploadAttachment,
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
      settings.of({ default_site: "", page_size: 25 }),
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
    "creating a page at the top of the tree",
    call(createPage, { space: "98304", text: "Hi", title: "Q3 plan/draft" }),
    [`POST ${V2}/pages?root-level=true`],
  ],
  [
    "creating a page under a parent, the space by key",
    call(createPage, {
      parent_id: "123",
      space: "ENG",
      text: "Hi",
      title: "Q3 plan/draft",
    }),
    [`GET ${V2}/spaces?keys=ENG`, `POST ${V2}/pages`],
  ],
  [
    "renaming a page, which reads it first",
    call(updatePage, { id: "123", title: "Q3 plan/draft" }),
    [`GET ${V2}/pages/123?body-format=storage`, `PUT ${V2}/pages/123`],
  ],
  [
    "replacing a page at a known version",
    call(updatePage, {
      id: "123",
      text: "Hi",
      title: "Q3 plan/draft",
      version: 3,
    }),
    [`PUT ${V2}/pages/123`],
  ],
  [
    "deleting a page",
    call(deletePage, { id: "123" }),
    [`DELETE ${V2}/pages/123`],
  ],
  [
    "listing a page's comments",
    call(listComments, { cursor: "a b+/=", id: "123" }),
    [
      `GET ${V2}/pages/123/footer-comments?body-format=storage&cursor=a+b%2B%2F%3D&limit=25`,
    ],
  ],
  [
    "adding a comment",
    call(createComment, { id: "123", text: "Q3 plan/draft" }),
    [`POST ${V2}/footer-comments`],
  ],
  [
    "listing a page's inline comments",
    call(listInlineComments, { id: "123", resolution: ["open", "resolved"] }),
    [
      `GET ${V2}/pages/123/inline-comments?body-format=storage&limit=25&resolution-status=open%2Cresolved`,
    ],
  ],
  [
    "adding an inline comment, which reads the page first",
    call(createInlineComment, {
      id: "123",
      selection: "Q3 plan/draft",
      text: "a.b+c@example.com",
    }),
    [`GET ${V2}/pages/123?body-format=storage`, `POST ${V2}/inline-comments`],
  ],
  [
    "resolving an inline comment at its next version",
    call(resolveInlineComment, { comment_id: "789", resolved: true }),
    [
      `GET ${V2}/inline-comments/789?body-format=storage`,
      `PUT ${V2}/inline-comments/789`,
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
    "creating a blog post",
    call(createBlogPost, {
      space: "98304",
      text: "Hi",
      title: "Q3 plan/draft",
    }),
    [`POST ${V2}/blogposts`],
  ],
  [
    "renaming a blog post, which reads it first",
    call(updateBlogPost, { id: "123", title: "Q3 plan/draft" }),
    [`GET ${V2}/blogposts/123?body-format=storage`, `PUT ${V2}/blogposts/123`],
  ],
  [
    "attaching a file",
    call(uploadAttachment, {
      file: { base64: "aGk=", content_type: "text/plain", name: "notes.txt" },
      id: "123",
    }),
    [`PUT ${V1}/content/123/child/attachment`],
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
