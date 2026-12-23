import assert from "node:assert/strict";

import { test } from "vitest";

import { parsePullReadPage, pullReadQuery } from "./lander-query.ts";

const HEAD = "a".repeat(40);
const UPDATED_AT = "2026-12-18T12:00:00Z";
const VERDICT_AT = "2026-12-18T12:01:00Z";

const response = {
  data: {
    repository: {
      pullRequests: {
        pageInfo: { endCursor: null, hasNextPage: false },
        nodes: [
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
                pageInfo: { hasNextPage: false },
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
    statusChecksHaveNextPage: false,
    updatedAt: UPDATED_AT,
  },
];

test("parses a raw repository pull-request page and its comments and checks", () => {
  assert.deepEqual(parsePullReadPage(JSON.stringify(response)), {
    endCursor: null,
    hasNextPage: false,
    pulls: expected,
  });
});

test("reads the number of the GitHub stack a pull request is in", () => {
  const { pullRequests } = response.data.repository;
  const inStack = (stack: { readonly number: number } | null) =>
    parsePullReadPage(
      JSON.stringify({
        data: {
          repository: {
            pullRequests: {
              ...pullRequests,
              nodes: pullRequests.nodes.map((pull) => ({ ...pull, stack })),
            },
          },
        },
      })
    ).pulls.map((pull) => pull.stack);
  assert.deepEqual(inStack({ number: 5 }), [5]);
  assert.deepEqual(inStack(null), [undefined]);
  assert.match(pullReadQuery("owner/repo"), /stack \{ number \}/u);
});

test("keeps the cursor needed to read the next search page", () => {
  const nextPage = {
    ...response,
    data: {
      ...response.data,
      repository: {
        ...response.data.repository,
        pullRequests: {
          ...response.data.repository.pullRequests,
          pageInfo: {
            endCursor: "Y3Vyc29yLTE=",
            hasNextPage: true,
          },
        },
      },
    },
  };

  assert.deepEqual(parsePullReadPage(JSON.stringify(nextPage)), {
    endCursor: "Y3Vyc29yLTE=",
    hasNextPage: true,
    pulls: expected,
  });
});

test("retains the status-context pagination flag from a raw GraphQL fixture", () => {
  const paginatedContexts = {
    ...response,
    data: {
      ...response.data,
      repository: {
        ...response.data.repository,
        pullRequests: {
          ...response.data.repository.pullRequests,
          nodes: response.data.repository.pullRequests.nodes.map((pull) => ({
            ...pull,
            statusCheckRollup: {
              contexts: {
                pageInfo: { hasNextPage: true },
                nodes: Array.from({ length: 100 }, (_, index) => ({
                  __typename: "CheckRun",
                  conclusion: "SUCCESS",
                  name: `check-${index + 1}`,
                  status: "COMPLETED",
                })),
              },
            },
          })),
        },
      },
    },
  };

  const [pull] = parsePullReadPage(JSON.stringify(paginatedContexts)).pulls;
  assert.equal(pull?.statusCheckRollup.length, 100);
  assert.equal(pull?.statusChecksHaveNextPage, true);
  assert.match(
    pullReadQuery("owner/repo"),
    /contexts\(first: 100\)\s*\{\s*pageInfo\s*\{\s*hasNextPage\s*\}/su
  );
});

test("the GraphQL query selects the node type used by the response parser", () => {
  const query = pullReadQuery("owner/repo");

  assert.match(query, /nodes\s*\{\s*__typename\s+\.\.\. on PullRequest/su);
  assert.ok(query.includes('repository(owner: "owner", name: "repo")'));
  assert.ok(query.includes("states: OPEN"));
  assert.ok(query.includes('labels: ["land"]'));
  assert.match(query, /orderBy: \{ field: UPDATED_AT, direction: DESC \}/u);
  assert.doesNotMatch(query, /search\(/u);
  assert.ok(query.includes("comments(last: 100"));
});
