// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of the answer. No engine, no connect, no PlanetScale. Answers follow the shapes
// of PlanetScale's OpenAPI document.
import assert from "node:assert/strict";

import { Service } from "connect/contracts";
import { refusedWith, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  createBranch,
  deleteBranch,
  getBranch,
  getDeployRequest,
  listDatabases,
  listOrganizations,
  listRoles,
  ServiceRefused,
  UnexpectedAnswer,
} from "../src/contracts.ts";
import {
  createBranchLive,
  deleteBranchLive,
  getBranchLive,
  getDeployRequestLive,
  listDatabasesLive,
  listOrganizationsLive,
  listRolesLive,
} from "../src/inventory.ts";
import {
  getInstantMetrics,
  getMetrics,
  listQueries,
} from "../src/performance-contracts.ts";
import {
  getInstantMetricsLive,
  getMetricsLive,
  listQueriesLive,
} from "../src/performance.ts";
import { planetscale } from "../src/service.ts";

const functions = serve(
  listOrganizationsLive,
  listDatabasesLive,
  getBranchLive,
  createBranchLive,
  deleteBranchLive,
  getMetricsLive,
  getInstantMetricsLive,
  listQueriesLive,
  listRolesLive,
  getDeployRequestLive
);
const connect = (answer: Answer | ((sent: Sent) => Answer)) =>
  withConnect(functions, answer);

const REGION = {
  display_name: "AWS eu-central-1",
  extra: "dropped",
  slug: "eu-central",
};
const BRANCH = {
  actor: null,
  cluster_name: "PS-10",
  created_at: "2026-11-01T10:00:00Z",
  deletion_protected: false,
  has_replicas: true,
  html_url: "https://app.planetscale.com/acme/app-db/main",
  id: "b1",
  kind: "postgresql",
  name: "main",
  parent_branch: null,
  production: true,
  ready: true,
  region: REGION,
  safe_migrations: false,
  schema_last_updated_at: null,
  sharded: false,
  state: "ready",
  updated_at: "2026-11-02T10:00:00Z",
};
const { actor: _actor, ...branchOut } = BRANCH;
const BRANCH_OUT = {
  ...branchOut,
  region: { display_name: REGION.display_name, slug: REGION.slug },
};

test("listing organizations keeps the contract's fields and the next page", async () => {
  const { run, sent } = connect({
    body: {
      current_page: 1,
      data: [
        {
          billing_email: "not part of the contract",
          created_at: "2025-01-01T00:00:00Z",
          database_count: 3,
          id: "o1",
          name: "acme",
          plan: "scaler_pro",
          sso: false,
        },
      ],
      next_page: 2,
      type: "list",
    },
    status: 200,
  });
  const result = await run(call(listOrganizations, { per_page: 10 }));
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/v1/organizations",
      query: { per_page: "10" },
      service: "planetscale",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    next_page: 2,
    organizations: [
      {
        created_at: "2025-01-01T00:00:00Z",
        database_count: 3,
        id: "o1",
        name: "acme",
        plan: "scaler_pro",
        sso: false,
      },
    ],
  });
});

test("a list without a next page says null, and the account named is the one used", async () => {
  const { run, sent } = connect({ body: { data: [] }, status: 200 });
  const result = await run(
    call(listDatabases, { account: "personal", organization: "acme", q: "app" })
  );
  assert.deepEqual(sent, [
    {
      account: "personal",
      method: "GET",
      path: "/v1/organizations/acme/databases",
      query: { q: "app" },
      service: "planetscale",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { databases: [], next_page: null });
});

test("reading a branch goes to its address and drops fields outside the contract", async () => {
  const { run, sent } = connect({ body: BRANCH, status: 200 });
  const result = await run(
    call(getBranch, {
      branch: "main",
      database: "app-db",
      organization: "acme",
    })
  );
  assert.equal(
    sent[0]?.path,
    "/v1/organizations/acme/databases/app-db/branches/main"
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, BRANCH_OUT);
});

test("branch metrics send several names as one comma-separated value", async () => {
  const { run, sent } = connect({
    body: {
      end_date: "2026-12-08T10:00:00Z",
      interval: 60,
      series: [
        {
          label: "Queries",
          labels: { tablet_type: "primary" },
          metric: "queries",
          points: [
            [1_788_973_200, 42],
            [1_788_973_260, null],
          ],
          type: "TimeSeries",
        },
      ],
      start_date: "2026-12-08T09:45:00Z",
      type: "MetricSeries",
    },
    status: 200,
  });
  const result = await run(
    call(getMetrics, {
      branch: "main",
      database: "app-db",
      metrics: ["queries", "latency_p99"],
      organization: "acme",
      period: "15m",
    })
  );
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/v1/organizations/acme/databases/app-db/branches/main/metrics",
      query: { metrics: "queries,latency_p99", period: "15m" },
      service: "planetscale",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.series[0]?.points, [
    [1_788_973_200, 42],
    [1_788_973_260, null],
  ]);
});

test("instant metrics go to metrics/instant", async () => {
  const { run, sent } = connect({
    body: {
      branch: { id: "b1", name: "main" },
      metrics: [
        {
          label: "Disk used",
          metric: "planetscale_volume_usage_percentage",
          values: [{ pod: "p-0", role: "primary", value: 41.5 }],
        },
      ],
      type: "InstantMetrics",
    },
    status: 200,
  });
  const result = await run(
    call(getInstantMetrics, {
      branch: "main",
      database: "app-db",
      organization: "acme",
    })
  );
  assert.equal(
    sent[0]?.path,
    "/v1/organizations/acme/databases/app-db/branches/main/metrics/instant"
  );
  assert.deepEqual(sent[0]?.query, {});
  assert.ok(result._tag === "Success");
  assert.equal(result.success.metrics[0]?.values[0]?.value, 41.5);
});

test("Query Insights hands back the patterns under queries", async () => {
  const pattern = {
    error_count: 0,
    fingerprint: "f1",
    id: "q1",
    keyspace: "app",
    last_run_at: "2026-12-08T09:59:00Z",
    max_latency: 120.5,
    normalized_sql: "select * from users where id = $1",
    p50_latency: 1.2,
    p99_latency: 9.8,
    query_count: 1000,
    rows_read_per_returned: 1,
    statement_type: "SELECT",
    sum_rows_affected: 0,
    sum_rows_read: 1000,
    sum_rows_returned: 1000,
    sum_total_duration_millis: 1500,
    sum_total_duration_percent: 12.5,
    syntax_highlighted_sql: "not part of the contract",
    tables: ["users"],
    time_per_query: 1.5,
  };
  const { run, sent } = connect({ body: { data: [pattern] }, status: 200 });
  const result = await run(
    call(listQueries, {
      branch: "main",
      database: "app-db",
      organization: "acme",
      period: "1h",
      sort: "totalTime",
    })
  );
  assert.deepEqual(sent[0]?.query, { period: "1h", sort: "totalTime" });
  assert.ok(result._tag === "Success");
  const { syntax_highlighted_sql: _dropped, ...kept } = pattern;
  assert.deepEqual(result.success, { queries: [kept] });
});

test("roles never carry a password, even when the answer has one", async () => {
  const { run } = connect({
    body: {
      data: [
        {
          access_host_url: "eu-central.pg.psdb.cloud",
          created_at: "2026-11-01T10:00:00Z",
          database_name: "postgres",
          default: false,
          expired: false,
          expires_at: null,
          id: "r1",
          inherited_roles: ["pg_read_all_data"],
          name: "reader",
          password: "only-seen-at-creation",
          ready: true,
          ttl: null,
          username: "reader.abc",
        },
      ],
      next_page: null,
    },
    status: 200,
  });
  const result = await run(
    call(listRoles, {
      branch: "main",
      database: "app-db",
      organization: "acme",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(
    JSON.stringify(result.success).includes("only-seen-at-creation"),
    false
  );
});

test("connect is told to withhold credentials from every answer", () => {
  for (const field of [
    "password",
    "plain_text",
    "connection_strings",
    "database_url",
  ]) {
    assert.ok(
      planetscale.service.api.withhold?.includes(field) === true,
      field
    );
  }
});

test("creating a branch sends only the fields that were given", async () => {
  const { run, sent } = connect({
    body: { ...BRANCH, name: "fix-index" },
    status: 201,
  });
  const result = await run(
    call(createBranch, {
      database: "app-db",
      name: "fix-index",
      organization: "acme",
    })
  );
  assert.deepEqual(sent, [
    {
      body: { name: "fix-index" },
      method: "POST",
      path: "/v1/organizations/acme/databases/app-db/branches",
      service: "planetscale",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.name, "fix-index");
});

test("deleting a branch hands back its name, as PlanetScale answers with nothing", async () => {
  const { run, sent } = connect({ body: "", status: 204 });
  const result = await run(
    call(deleteBranch, {
      branch: "fix-index",
      database: "app-db",
      organization: "acme",
    })
  );
  assert.equal(sent[0]?.method, "DELETE");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { branch: "fix-index" });
});

test("a refusal reaches the caller as a typed failure with its status", async () => {
  const { run } = connect({
    body: { code: "forbidden", message: "Missing scope write_branches" },
    status: 403,
  });
  const result = await run(
    call(createBranch, { database: "app-db", name: "x", organization: "acme" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "write_branches" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 403,
  });
  assert.ok(!result.failure.message.includes("write_branches"));
});

test("an answer that is not the documented shape is UnexpectedAnswer", async () => {
  const { run } = connect({ body: { name: "main" }, status: 200 });
  const result = await run(
    call(getBranch, {
      branch: "main",
      database: "app-db",
      organization: "acme",
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
});

test("a name that is not a name never becomes part of the address", async () => {
  const { run, sent } = connect({ body: BRANCH, status: 200 });
  const results = await Promise.all(
    [
      { branch: "..", database: "app-db", organization: "acme" },
      { branch: "main", database: "app-db/../x", organization: "acme" },
      { branch: "main", database: "app-db", organization: "acme?x=1" },
    ].map(async (input) => await run(call(getBranch, input)))
  );
  assert.ok(results.every((result) => result._tag === "Failure"));
  const number = await run(
    call(getDeployRequest, {
      database: "app-db",
      number: 0,
      organization: "acme",
    })
  );
  assert.ok(number._tag === "Failure");
  assert.deepEqual(sent, []);
});

test("PlanetScale declares dynamic registration, issuer discovery, six needed reads and every other right", () => {
  const decoded = Schema.decodeUnknownSync(Service)(planetscale.service);
  assert.equal(decoded.auth.type, "oauth2");
  assert.equal(decoded.auth.client.type, "dynamic");
  assert.equal(decoded.auth.issuer, "https://api.planetscale.com");
  assert.equal(decoded.auth.authorization_endpoint, undefined);
  assert.equal(decoded.auth.token_endpoint, undefined);
  assert.deepEqual(decoded.auth.scopes, [
    "read_user",
    "read_organizations",
    "read_organization",
    "read_databases",
    "organization:read_branches",
    "organization:read_backups",
  ]);
  const more = decoded.auth.more_scopes ?? [];
  assert.ok(more.includes("organization:write_branches"));
  assert.ok(more.includes("organization:deploy_deploy_requests"));
  assert.equal(
    new Set([...decoded.auth.scopes, ...more]).size,
    6 + more.length
  );
});

test("Connect accepts the optional app instructions that ask for every scope", () => {
  const service = Schema.decodeUnknownSync(Service)(planetscale.service);
  withConnect(functions, { body: {}, status: 200 }, { service });
  assert.equal(service.auth.type, "oauth2");
  const app = service.connecting?.app_from;
  assert.equal(app?.url, "https://planetscale.com/docs/api/reference/oauth");
  assert.ok(app.how !== undefined);
  assert.ok(app.how.includes("OAuth applications"));
  assert.ok(app.how.includes("every user and organization scope"));
});
