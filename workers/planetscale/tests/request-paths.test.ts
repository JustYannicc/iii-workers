// Where each function sends its request, as connect fills the path template: the exact method,
// path and query, through connect's stand-in. What sits under a branch keeps its real slashes
// (metrics/instant, insights/errors), and an id under it is one encoded segment.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Effect } from "effect";
import { call, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import {
  createBranch,
  deleteBranch,
  getBranch,
  getChange,
  getDatabase,
  getDeployRequest,
  getRole,
  listBackups,
  listBranches,
  listChanges,
  listClusterSizes,
  listDatabases,
  listDeployRequests,
  listOrganizations,
  listParameters,
  listRoles,
} from "../src/contracts.ts";
import {
  createBranchLive,
  deleteBranchLive,
  getBranchLive,
  getChangeLive,
  getDatabaseLive,
  getDeployRequestLive,
  getRoleLive,
  listBackupsLive,
  listBranchesLive,
  listChangesLive,
  listClusterSizesLive,
  listDatabasesLive,
  listDeployRequestsLive,
  listOrganizationsLive,
  listParametersLive,
  listRolesLive,
} from "../src/inventory.ts";
import {
  getInstantMetrics,
  getMetrics,
  getQueryMetrics,
  listQueries,
  listQueryErrors,
} from "../src/performance-contracts.ts";
import {
  getInstantMetricsLive,
  getMetricsLive,
  getQueryMetricsLive,
  listQueriesLive,
  listQueryErrorsLive,
} from "../src/performance.ts";

const functions = serve(
  listOrganizationsLive,
  listDatabasesLive,
  getDatabaseLive,
  listBranchesLive,
  getBranchLive,
  createBranchLive,
  deleteBranchLive,
  listChangesLive,
  getChangeLive,
  listParametersLive,
  listRolesLive,
  getRoleLive,
  listBackupsLive,
  listDeployRequestsLive,
  getDeployRequestLive,
  listClusterSizesLive,
  getMetricsLive,
  getInstantMetricsLive,
  getQueryMetricsLive,
  listQueriesLive,
  listQueryErrorsLive
);

// Names are letters, digits, _ and - (connect/service's Id), so nothing in them needs encoding;
// words a person types go in the query, where a space, @, / and + are encoded as a query's are.
const IN_DATABASE = {
  account: "work",
  database: "app-db_2",
  organization: "Acme_co",
};
const ON_BRANCH = { ...IN_DATABASE, branch: "feature-x_1" };
const DATABASE = "/v1/organizations/Acme_co/databases/app-db_2";
const BRANCH = `${DATABASE}/branches/feature-x_1`;
const WORDS = "a.b+c@example.com Q3 plan/draft";
const WORDS_SENT = "a.b%2Bc%40example.com+Q3+plan%2Fdraft";

/** What a case is, the call it makes, and the requests that call sends, in order. */
type Case = readonly [
  string,
  Effect.Effect<unknown, unknown, IIIWorker>,
  readonly string[],
];

const cases: readonly Case[] = [
  [
    "listing organizations",
    call(listOrganizations, { account: "work", page: 2 }),
    ["GET /v1/organizations?page=2"],
  ],
  [
    "listing databases",
    call(listDatabases, { account: "work", organization: "Acme_co", q: WORDS }),
    [`GET /v1/organizations/Acme_co/databases?q=${WORDS_SENT}`],
  ],
  ["getting a database", call(getDatabase, IN_DATABASE), [`GET ${DATABASE}`]],
  [
    "listing branches",
    call(listBranches, { ...IN_DATABASE, per_page: 5 }),
    [`GET ${DATABASE}/branches?per_page=5`],
  ],
  ["getting a branch", call(getBranch, ON_BRANCH), [`GET ${BRANCH}`]],
  [
    "creating a branch",
    call(createBranch, { ...IN_DATABASE, name: "new-one" }),
    [`POST ${DATABASE}/branches`],
  ],
  ["deleting a branch", call(deleteBranch, ON_BRANCH), [`DELETE ${BRANCH}`]],
  [
    "listing a branch's changes",
    call(listChanges, { ...ON_BRANCH, page: 3 }),
    [`GET ${BRANCH}/changes?page=3`],
  ],
  [
    "getting a change",
    call(getChange, { ...ON_BRANCH, id: "chg_9-Z" }),
    [`GET ${BRANCH}/changes/chg_9-Z`],
  ],
  [
    "listing a branch's parameters",
    call(listParameters, { ...ON_BRANCH, internal: false }),
    [`GET ${BRANCH}/parameters?internal=false`],
  ],
  [
    "listing a branch's roles",
    call(listRoles, { ...ON_BRANCH, q: WORDS }),
    [`GET ${BRANCH}/roles?q=${WORDS_SENT}`],
  ],
  [
    "getting a role",
    call(getRole, { ...ON_BRANCH, id: "role_7-a" }),
    [`GET ${BRANCH}/roles/role_7-a`],
  ],
  [
    "listing a branch's backups",
    call(listBackups, { ...ON_BRANCH, state: "success" }),
    [`GET ${BRANCH}/backups?state=success`],
  ],
  [
    "listing deploy requests",
    call(listDeployRequests, { ...IN_DATABASE, into_branch: "main" }),
    [`GET ${DATABASE}/deploy-requests?into_branch=main`],
  ],
  [
    "getting a deploy request",
    call(getDeployRequest, { ...IN_DATABASE, number: 12 }),
    [`GET ${DATABASE}/deploy-requests/12`],
  ],
  [
    "listing cluster sizes",
    call(listClusterSizes, {
      account: "work",
      organization: "Acme_co",
      region: "us east/1",
    }),
    ["GET /v1/organizations/Acme_co/cluster-size-skus?region=us+east%2F1"],
  ],
  [
    "getting a branch's metrics",
    call(getMetrics, { ...ON_BRANCH, metrics: ["queries", "latency_p99"] }),
    [`GET ${BRANCH}/metrics?metrics=queries%2Clatency_p99`],
  ],
  [
    "getting a branch's metrics now",
    call(getInstantMetrics, ON_BRANCH),
    [`GET ${BRANCH}/metrics/instant`],
  ],
  [
    "getting a branch's query metrics",
    call(getQueryMetrics, { ...ON_BRANCH, fingerprint: "abc/123" }),
    [`GET ${BRANCH}/metrics/query?fingerprint=abc%2F123`],
  ],
  [
    "listing a branch's query patterns",
    call(listQueries, { ...ON_BRANCH, q: WORDS }),
    [`GET ${BRANCH}/insights?q=${WORDS_SENT}`],
  ],
  [
    "listing a branch's query errors",
    call(listQueryErrors, { ...ON_BRANCH, sort: "count" }),
    [`GET ${BRANCH}/insights/errors?sort=count`],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, { body: {}, status: 200 });
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
