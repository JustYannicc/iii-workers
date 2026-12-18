import assert from "node:assert/strict";

import { test } from "vitest";

import { parsePullReadResponse, pullReadQuery } from "./lander-query.ts";

const HEAD = "a".repeat(40);
const UPDATED_AT = "2026-12-18T12:00:00Z";
const VERDICT_AT = "2026-12-18T12:01:00Z";

const response = {
  data: {
    search: {
      pageInfo: { endCursor: null, hasNextPage: false },
      nodes: [
        { __typename: "Issue" },
        {
          __typename: "PullRequest",
          baseRefName: "main",
          comments: {
            nodes: [
              {
                author: { login: "writer" },
                authorAssociation: "OWNER",
                body: `Queued to land at ${HEAD}.`,
                createdAt: UPDATED_AT,
                databaseId: 1,
                updatedAt: UPDATED_AT,
              },
              {
                author: { login: "github-actions[bot]" },
                authorAssociation: "NONE",
                body: `Not landed at ${HEAD}: check failed.`,
                createdAt: VERDICT_AT,
                databaseId: 2,
                updatedAt: VERDICT_AT,
              },
              {
                author: { login: "reader" },
                authorAssociation: "NONE",
                body: `Queued to land at ${HEAD}.`,
                createdAt: "2026-12-18T12:02:00Z",
                databaseId: 3,
                updatedAt: "2026-12-18T12:02:00Z",
              },
            ],
            pageInfo: { hasPreviousPage: false },
          },
          headRefOid: HEAD,
          isDraft: false,
          number: 7,
          state: "OPEN",
          statusCheckRollup: {
            contexts: {
              nodes: [
                {
                  __typename: "CheckRun",
                  completedAt: "2026-12-18T12:03:00Z",
                  conclusion: "SUCCESS",
                  name: "tests",
                  startedAt: "2026-12-18T12:02:00Z",
                  status: "COMPLETED",
                },
                {
                  __typename: "StatusContext",
                  context: "lint",
                  state: "SUCCESS",
                },
              ],
            },
          },
          updatedAt: UPDATED_AT,
        },
      ],
    },
  },
};

const expected = [
  {
    baseRefName: "main",
    comments: [
      {
        at: UPDATED_AT,
        body: `Queued to land at ${HEAD}.`,
        by: "writer",
        id: 1,
        updatedAt: UPDATED_AT,
      },
      {
        at: VERDICT_AT,
        body: `Not landed at ${HEAD}: check failed.`,
        by: "github-actions[bot]",
        id: 2,
        updatedAt: VERDICT_AT,
      },
    ],
    commentsHavePrevious: false,
    headRefOid: HEAD,
    isDraft: false,
    number: 7,
    state: "OPEN",
    statusCheckRollup: [
      {
        completedAt: "2026-12-18T12:03:00Z",
        conclusion: "SUCCESS",
        name: "tests",
        startedAt: "2026-12-18T12:02:00Z",
        status: "COMPLETED",
      },
      { context: "lint", state: "SUCCESS" },
    ],
    updatedAt: UPDATED_AT,
  },
];

test("parses raw GitHub GraphQL search nodes and their nested comments and checks", () => {
  assert.deepEqual(parsePullReadResponse(JSON.stringify(response)), expected);
  assert.deepEqual(
    parsePullReadResponse(JSON.stringify([response, response])),
    [...expected, ...expected]
  );
});

test("the GraphQL query selects the node type used by the response parser", () => {
  const query = pullReadQuery("owner/repo", "2026-12-18T00:00:00Z");

  assert.match(query, /nodes\s*\{\s*__typename\s+\.\.\. on PullRequest/su);
  assert.ok(query.includes("repo:owner/repo is:pr is:open label:land"));
  assert.ok(query.includes("comments(last: 100"));
});
