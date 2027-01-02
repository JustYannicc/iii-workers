// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. Every path starts with the site's
// cloud id; the generated functions build theirs from Atlassian's documents. What a function that asks
// sends once the person approved is in approved.test.ts, for every one of them.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import { listAccounts } from "connect/contracts";
import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Option } from "effect";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  agileGetBoard,
  apiGetIssue,
  apiGetIssueProperty,
  downloadAttachment,
  getIssue,
  listComments,
  listCreateFields,
  listIssueTypes,
  listProjects,
  listTransitions,
  listWorklogs,
  readLinkedItems,
  searchIssues,
  searchUsers,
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
        console_changes: false,
        poll_seconds: 60,
        watch_seconds: 60,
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

const API = `/ex/jira/${SITE.id}/rest/api/3`;

// What Jira answers each request with, enough for a function to make its next one: issue types
// one per page of two, so create metadata reads a second page; a file's bytes as base64.
const bodyOf = ({ method, path, query }: Sent) => {
  if (path.endsWith("/issuetypes")) {
    const first = String(query?.startAt) === "0";
    return {
      issueTypes: [
        { id: first ? "10001" : "10002", name: first ? "Bug" : "Sub task" },
      ],
      total: 2,
    };
  }
  if (path.includes("/issuetypes/")) {
    return { fields: [], total: 0 };
  }
  if (path.endsWith("/transitions") && method === "GET") {
    return { transitions: [{ id: "31", name: "Done", to: { name: "Done" } }] };
  }
  if (path.includes("/attachment/content/")) {
    return "aGk=";
  }
  if (path.includes("/attachment/")) {
    return { filename: "notes.txt", mimeType: "text/plain", size: 2 };
  }
  if (path.endsWith("/comment") && method === "GET") {
    return { comments: [] };
  }
  if (path.endsWith("/worklog") && method === "GET") {
    return { worklogs: [] };
  }
  if (path.endsWith("/search/jql")) {
    return { issues: [] };
  }
  if (path.endsWith("/project/search")) {
    return { values: [] };
  }
  if (path.endsWith("/user/search")) {
    return [];
  }
  if (path.includes("/rest/agile/")) {
    return {};
  }
  return { id: "10000", key: "PROJ-1" };
};

const answer = (sent: Sent): Answer => ({ body: bodyOf(sent), status: 200 });

const cases = [
  [
    "searching issues",
    call(searchIssues, { jql: "project = PROJ" }),
    [`POST ${API}/search/jql`],
  ],
  [
    "getting an issue",
    call(getIssue, { key: "PROJ-1" }),
    [
      `GET ${API}/issue/PROJ-1?fields=summary%2Cstatus%2Cissuetype%2Cpriority%2Cassignee%2Cproject%2Ccreated%2Cupdated%2Cdescription%2Creporter%2Clabels%2Cduedate%2Cparent%2Csubtasks`,
    ],
  ],
  [
    "listing an issue's transitions",
    call(listTransitions, { key: "PROJ-1" }),
    [`GET ${API}/issue/PROJ-1/transitions`],
  ],
  [
    "listing an issue's comments",
    call(listComments, { key: "PROJ-1" }),
    [
      `GET ${API}/issue/PROJ-1/comment?maxResults=25&orderBy=-created&startAt=0`,
    ],
  ],
  [
    "listing projects",
    call(listProjects, { query: "Q3 plan/draft" }),
    [`GET ${API}/project/search?maxResults=25&query=Q3+plan%2Fdraft&startAt=0`],
  ],
  [
    "listing a project's issue types, page after page",
    call(listIssueTypes, { project: "PROJ" }),
    [
      `GET ${API}/issue/createmeta/PROJ/issuetypes?maxResults=200&startAt=0`,
      `GET ${API}/issue/createmeta/PROJ/issuetypes?maxResults=200&startAt=1`,
    ],
  ],
  [
    "listing a create's fields for an issue type named, after finding its id",
    call(listCreateFields, { issue_type: "Sub task", project: "PROJ" }),
    [
      `GET ${API}/issue/createmeta/PROJ/issuetypes?maxResults=200&startAt=0`,
      `GET ${API}/issue/createmeta/PROJ/issuetypes?maxResults=200&startAt=1`,
      `GET ${API}/issue/createmeta/PROJ/issuetypes/10002?maxResults=200&startAt=0`,
    ],
  ],
  [
    "listing a create's fields for an issue type by its id",
    call(listCreateFields, { issue_type: "10001", project: "PROJ" }),
    [
      `GET ${API}/issue/createmeta/PROJ/issuetypes/10001?maxResults=200&startAt=0`,
    ],
  ],
  [
    "searching people",
    call(searchUsers, { query: "a.b+c@example.com" }),
    [
      `GET ${API}/user/search?maxResults=25&query=a.b%2Bc%40example.com&startAt=0`,
    ],
  ],
  [
    "listing an issue's worklogs",
    call(listWorklogs, { key: "PROJ-1", start_at: 5 }),
    [`GET ${API}/issue/PROJ-1/worklog?maxResults=25&startAt=5`],
  ],
  [
    "downloading an attachment: its details, then its bytes",
    call(downloadAttachment, { id: "10300" }),
    [
      `GET ${API}/attachment/10300`,
      `GET ${API}/attachment/content/10300?redirect=false`,
    ],
  ],
  // A generated function: a path value with a space, /, + and @ is one segment, each encoded.
  [
    "a generated function with a path value holding a space, /, + and @",
    call(apiGetIssueProperty, {
      issueIdOrKey: "PROJ-1",
      propertyKey: "Q3 plan/draft+a.b@example.com",
    }),
    [
      `GET ${API}/issue/PROJ-1/properties/Q3%20plan%2Fdraft%2Ba.b%40example.com`,
    ],
  ],
  // A list Jira takes repeated goes in the path's own query, each value encoded.
  [
    "a generated function with a repeated query list",
    call(apiGetIssue, {
      expand: "names",
      fields: ["summary", "a/b c+d"],
      issueIdOrKey: "PROJ-1",
    }),
    [
      `GET ${API}/issue/PROJ-1?fields=summary&fields=a%2Fb%20c%2Bd&expand=names`,
    ],
  ],
  [
    "a generated Jira Software function",
    call(agileGetBoard, { boardId: 7 }),
    [`GET /ex/jira/${SITE.id}/rest/agile/1.0/board/7`],
  ],
] as const;

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, answer);
    const result = await run(effect);
    assert.equal(
      result._tag,
      "Success",
      String(result._tag === "Failure" && result.failure)
    );
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

test("reading linked issues asks for all of a site's at once", async () => {
  const account = {
    account: "work",
    connected_at: "2026-12-08T10:00:00.000Z",
    default: true,
    identity: { id: "u-1", name: "ada@example.com" },
    labels: [],
    scopes: [],
    service: "atlassian",
    services: ["jira"],
    sign_in_url: "https://engine.example.com/connect/start?service=jira",
    status: "connected" as const,
  };
  const { run, sent } = withConnect(
    Layer.mergeAll(
      functions,
      serve(
        implement(listAccounts, () => Effect.succeed({ accounts: [account] }))
      )
    ),
    () => ({
      body: {
        issues: ["PROJ-1", "PROJ-2"].map((key) => ({
          fields: { status: { name: "To Do" }, summary: key },
          key,
        })),
      },
      status: 200,
    })
  );
  const ticket = {
    host: "example.atlassian.net",
    kind: "issue",
    scope: "PROJ",
  };
  await run(
    call(readLinkedItems, {
      items: [
        { ...ticket, id: "a", key: "PROJ-1" },
        { ...ticket, id: "b", key: "PROJ-2" },
      ],
    })
  );
  assert.deepEqual(sent.map(wentTo), [`POST ${API}/issue/bulkfetch`]);
});
