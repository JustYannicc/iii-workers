// The answers PlanetScale gives as a bare list, and the lists of what hangs off a branch: each
// decodes into the contract's shape. Answers follow PlanetScale's OpenAPI document.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  listBackups,
  listChanges,
  listClusterSizes,
  listParameters,
} from "../src/contracts.ts";
import {
  listBackupsLive,
  listChangesLive,
  listClusterSizesLive,
  listParametersLive,
} from "../src/inventory.ts";
import { listQueryErrors } from "../src/performance-contracts.ts";
import { listQueryErrorsLive } from "../src/performance.ts";

const functions = serve(
  listBackupsLive,
  listChangesLive,
  listClusterSizesLive,
  listParametersLive,
  listQueryErrorsLive
);
const ON_BRANCH = { branch: "main", database: "app-db", organization: "acme" };
const BRANCH_PATH = "/v1/organizations/acme/databases/app-db/branches/main";

test("cluster parameters come as a bare list and are handed back under parameters", async () => {
  const parameter = {
    category: "Connections",
    default_value: "100",
    description: "Most concurrent connections.",
    display_name: "max_connections",
    internal: false,
    name: "max_connections",
    namespace: "pgconf",
    parameter_type: "integer",
    restart: true,
    url: "not part of the contract",
    value: "200",
  };
  const { run, sent } = withConnect(functions, {
    body: [parameter],
    status: 200,
  });
  const result = await run(
    call(listParameters, { ...ON_BRANCH, internal: false })
  );
  assert.deepEqual(sent[0]?.path, `${BRANCH_PATH}/parameters`);
  assert.deepEqual(sent[0]?.query, { internal: "false" });
  assert.ok(result._tag === "Success");
  const { url: _dropped, ...kept } = parameter;
  assert.deepEqual(result.success, { parameters: [kept] });
});

test("cluster sizes come as a bare list, with prices only when asked", async () => {
  const size = {
    cpu: "1/8",
    development: true,
    display_name: "PS-5",
    enabled: true,
    metal: false,
    name: "PS_5",
    production: false,
    provider: null,
    ram: 536_870_912,
    rate: 5,
    storage: null,
  };
  const { run, sent } = withConnect(functions, { body: [size], status: 200 });
  const result = await run(
    call(listClusterSizes, {
      engine: "postgresql",
      organization: "acme",
      rates: true,
    })
  );
  assert.deepEqual(sent[0], {
    method: "GET",
    path: "/v1/organizations/acme/cluster-size-skus",
    query: { engine: "postgresql", rates: "true" },
    service: "planetscale",
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { sizes: [size] });
});

test("change requests of a branch list with their next page", async () => {
  const change = {
    actor: { avatar_url: "dropped", display_name: "Someone", id: "u1" },
    cluster_name: "PS_10",
    completed_at: null,
    created_at: "2026-11-20T10:00:00Z",
    id: "c1",
    parameters: { pgconf: { max_connections: "200" } },
    previous_cluster_name: "PS_5",
    previous_parameters: {},
    previous_replicas: 2,
    previous_version: "17",
    replicas: 2,
    started_at: "2026-11-20T10:01:00Z",
    state: "resizing",
    version: "17",
  };
  const { run, sent } = withConnect(functions, {
    body: { data: [change], next_page: 2 },
    status: 200,
  });
  const result = await run(call(listChanges, { ...ON_BRANCH, per_page: 1 }));
  assert.equal(sent[0]?.path, `${BRANCH_PATH}/changes`);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_page, 2);
  assert.deepEqual(result.success.changes[0]?.actor, {
    display_name: "Someone",
  });
  assert.deepEqual(result.success.changes[0]?.parameters, change.parameters);
});

test("backups list under backups, filtered by state", async () => {
  const backup = {
    completed_at: "2026-12-01T00:10:00Z",
    created_at: "2026-12-01T00:00:00Z",
    expires_at: "2026-12-08T00:00:00Z",
    id: "bk1",
    name: "2026.12.01 00:00:00",
    protected: false,
    size: 1_048_576,
    started_at: "2026-12-01T00:00:01Z",
    state: "success",
  };
  const { run, sent } = withConnect(functions, {
    body: { data: [backup], next_page: null },
    status: 200,
  });
  const result = await run(
    call(listBackups, { ...ON_BRANCH, state: "success" })
  );
  assert.deepEqual(sent[0]?.query, { state: "success" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { backups: [backup], next_page: null });
});

test("query errors go to insights/errors and come back under errors", async () => {
  const error = {
    error_count: 3,
    error_fingerprint: "e1",
    error_message: "duplicate key value violates unique constraint",
    id: "qe1",
    started_at: "2026-12-08T09:00:00Z",
    time_per_query: 2.5,
    total_duration_millis: 7,
  };
  const { run, sent } = withConnect(functions, {
    body: { data: [error] },
    status: 200,
  });
  const result = await run(
    call(listQueryErrors, { ...ON_BRANCH, period: "1d", sort: "count" })
  );
  assert.equal(sent[0]?.path, `${BRANCH_PATH}/insights/errors`);
  assert.deepEqual(sent[0]?.query, { period: "1d", sort: "count" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { errors: [error], more: false });
  const full = await run(call(listQueryErrors, { ...ON_BRANCH, per_page: 1 }));
  assert.ok(full._tag === "Success");
  assert.equal(full.success.more, true);
});
