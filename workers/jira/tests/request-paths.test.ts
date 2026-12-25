// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. Every path starts with the site's
// cloud id; the generated functions build theirs from Atlassian's documents.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Option } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  addWorklog,
  agileGetBoard,
  apiGetIssue,
  apiGetIssueProperty,
  createComment,
  createIssue,
  deleteComment,
  deleteIssue,
  downloadAttachment,
  getIssue,
  listComments,
  listCreateFields,
  listIssueTypes,
  listProjects,
  listTransitions,
  listWorklogs,
  searchIssues,
  searchUsers,
  transitionIssue,
  updateComment,
  updateIssue,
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

const API = `/ex/jira/${SITE.id}/rest/api/3`;
const COMMENT = { created: "2026-12-08", id: "10100", updated: "2026-12-08" };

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
  if (path.includes("/comment")) {
    return COMMENT;
  }
  if (path.endsWith("/worklog") && method === "GET") {
    return { worklogs: [] };
  }
  if (path.endsWith("/worklog")) {
    return { id: "10200", started: "2026-12-08T08:00:00.000+0000" };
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

/** A case: what it is, the call, and the lines it sends, in order. */
type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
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
    "creating an issue",
    call(createIssue, {
      issue_type: "Bug",
      project: "PROJ",
      summary: "Q3 plan/draft",
    }),
    [`POST ${API}/issue`],
  ],
  [
    "updating an issue by its id",
    call(updateIssue, { key: "10001", summary: "Q3 plan/draft" }),
    [`PUT ${API}/issue/10001`],
  ],
  [
    "deleting an issue",
    call(deleteIssue, { key: "PROJ-1" }),
    [`DELETE ${API}/issue/PROJ-1?deleteSubtasks=false`],
  ],
  [
    "listing an issue's transitions",
    call(listTransitions, { key: "PROJ-1" }),
    [`GET ${API}/issue/PROJ-1/transitions`],
  ],
  [
    "moving an issue by a transition's name",
    call(transitionIssue, { key: "PROJ-1", to: "Done" }),
    [
      `GET ${API}/issue/PROJ-1/transitions`,
      `POST ${API}/issue/PROJ-1/transitions`,
    ],
  ],
  [
    "listing an issue's comments",
    call(listComments, { key: "PROJ-1" }),
    [
      `GET ${API}/issue/PROJ-1/comment?maxResults=25&orderBy=-created&startAt=0`,
    ],
  ],
  [
    "adding a comment",
    call(createComment, { key: "PROJ-1", text: "Q3 plan/draft" }),
    [`POST ${API}/issue/PROJ-1/comment`],
  ],
  [
    "changing a comment",
    call(updateComment, { id: "10100", key: "PROJ-1", text: "Q3 plan/draft" }),
    [
      `GET ${API}/issue/PROJ-1/comment/10100`,
      `PUT ${API}/issue/PROJ-1/comment/10100`,
    ],
  ],
  [
    "deleting a comment",
    call(deleteComment, { id: "10100", key: "PROJ-1" }),
    [`DELETE ${API}/issue/PROJ-1/comment/10100`],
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
    [`GET ${API}/user/search?maxResults=25&query=a.b%2Bc%40example.com`],
  ],
  [
    "listing an issue's worklogs",
    call(listWorklogs, { key: "PROJ-1", start_at: 5 }),
    [`GET ${API}/issue/PROJ-1/worklog?maxResults=25&startAt=5`],
  ],
  [
    "logging work",
    call(addWorklog, {
      key: "PROJ-1",
      started: "2026-12-08T09:00:00+01:00",
      time_spent: "1h",
    }),
    [`POST ${API}/issue/PROJ-1/worklog?adjustEstimate=auto`],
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
];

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
