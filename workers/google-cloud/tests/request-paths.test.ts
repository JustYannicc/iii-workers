import assert from "node:assert/strict";

import {
  listAccounts,
  listClients,
  listServices as listRegistered,
} from "connect/contracts";
import { refusedWith, wentTo, withConnect } from "connect/testing";
import { Effect } from "effect";
import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createProject,
  enableServices,
  ensureApis,
  getOperation,
  getProject,
  getService,
  listProjects,
  listServices,
} from "../src/contracts.ts";
import { creation, enabling, projects, services } from "../src/service.ts";
import { account, client, CLIENT_ID } from "./google.ts";
import { served } from "./harness.ts";

// https://cloud.google.com/resource-manager/reference/rest/v3/projects
// https://cloud.google.com/resource-manager/reference/rest/v3/operations
const project = {
  displayName: "My Project",
  name: "projects/415104041262",
  parent: "folders/876",
  projectId: "tokyo-rain-123",
  state: "ACTIVE",
};
const project_id = project.projectId;
const pending = {
  name: "operations/create_project.global.123",
  metadata: { ready: false },
};

// https://cloud.google.com/service-usage/docs/reference/rest/v1/services
// https://cloud.google.com/service-usage/docs/reference/rest/v1/operations
const enabled = {
  config: { name: "serviceusage.googleapis.com", title: "Service Usage API" },
  name: "projects/123/services/serviceusage.googleapis.com",
  state: "ENABLED",
};
const usage = { name: "operations/acf.p2-123" };

const standIn = (source: typeof projects, body: Schema.JsonObject) =>
  withConnect(served, { body, status: 200 }, { service: source.service });

test("search forwards account, query and page token and uses the configured page size", async () => {
  const { run, sent } = standIn(projects, {
    projects: [project],
    nextPageToken: "more",
  });
  const result = await run(
    call(listProjects, {
      account: "second",
      query: "state:ACTIVE",
      page_token: "a+b",
    })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(result.success, {
    projects: [project],
    next_page_token: "more",
  });
  assert.deepEqual(sent.map(wentTo), [
    "GET /v3/projects:search?pageSize=25&pageToken=a%2Bb&query=state%3AACTIVE",
  ]);
  assert.equal(sent[0]?.service, "google-cloud");
  assert.equal(sent[0]?.account, "second");
});

test("get uses the project path and drops unrequested fields", async () => {
  const { run, sent } = standIn(projects, { ...project, etag: "unused" });
  const result = await run(call(getProject, { project_id }));
  assert.equal(result._tag, "Success");
  assert.deepEqual(result.success, project);
  assert.deepEqual(sent.map(wentTo), ["GET /v3/projects/tokyo-rain-123"]);
});

test("creation returns a pending operation even when Google omits done, and never names a parent", async () => {
  const { run, sent } = standIn(creation, pending);
  // Not in the contract: a caller's parent is dropped, never sent.
  const asked = {
    display_name: project.displayName,
    parent: project.parent,
    project_id,
  };
  const result = await run(call(createProject, asked));

  assert.equal(result._tag, "Success");
  assert.deepEqual(result.success, {
    ...pending,
    api: "resource_manager",
    done: false,
  });
  assert.deepEqual(sent.map(wentTo), ["POST /v3/projects"]);
  assert.equal(sent[0]?.service, "google-cloud-create");
  assert.deepEqual(sent[0]?.body, {
    displayName: project.displayName,
    projectId: project_id,
  });
});

test("a project operation is read from Resource Manager", async () => {
  const { run, sent } = standIn(projects, {
    ...pending,
    done: true,
    response: project,
  });
  const result = await run(call(getOperation, { name: pending.name }));
  assert.equal(result._tag, "Success");
  assert.equal(result.success.done, true);
  assert.deepEqual(result.success.response, project);
  assert.deepEqual(sent.map(wentTo), [
    "GET /v3/operations/create_project.global.123",
  ]);
  assert.equal(sent[0]?.service, "google-cloud");
});

test("only enabled services are requested, including on later pages", async () => {
  const { run, sent } = standIn(services, { services: [enabled] });
  const result = await run(
    call(listServices, { project_id: "123", limit: 10, page_token: "next" })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(result.success, {
    services: [enabled],
    next_page_token: null,
  });
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/projects/123/services?filter=state%3AENABLED&pageSize=10&pageToken=next",
  ]);
  assert.equal(sent[0]?.service, "google-cloud-services");
});

test("one service's state is read by its name on the project number", async () => {
  const disabled = { ...enabled, state: "DISABLED" };
  const { run, sent } = standIn(services, disabled);
  const result = await run(
    call(getService, {
      project_id: "123",
      service: "serviceusage.googleapis.com",
    })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(result.success, disabled);
  assert.deepEqual(sent.map(wentTo), [
    "GET /v1/projects/123/services/serviceusage.googleapis.com",
  ]);
  assert.equal(sent[0]?.service, "google-cloud-services");
});

test("a service's state by project ID resolves the number first, and only when Resource Manager names that ID", async () => {
  const { run, sent } = withConnect(
    served,
    (request) => ({
      body: request.service === projects.id ? project : enabled,
      status: 200,
    }),
    { service: services.service }
  );
  const result = await run(
    call(getService, { project_id, service: "serviceusage.googleapis.com" })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(sent.map(wentTo), [
    "GET /v3/projects/tokyo-rain-123",
    "GET /v1/projects/415104041262/services/serviceusage.googleapis.com",
  ]);
});

test("empty pages without repeated fields are valid", async () => {
  const one = await standIn(projects, {}).run(call(listProjects, {}));
  const two = await standIn(services, {}).run(
    call(listServices, { project_id: "123" })
  );
  assert.equal(one._tag, "Success");
  assert.equal(two._tag, "Success");
  assert.deepEqual(one.success, { projects: [], next_page_token: null });
  assert.deepEqual(two.success, { services: [], next_page_token: null });
});

test("one service uses enable with an empty JSON body", async () => {
  const { run, sent } = withConnect(
    served,
    (request) => ({
      body: request.service === projects.id ? project : usage,
      status: 200,
    }),
    { service: enabling.service }
  );
  const result = await run(
    call(enableServices, {
      account: "second",
      project_id,
      services: [enabled.config.name],
    })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(result.success, {
    ...usage,
    api: "service_usage",
    done: false,
  });
  assert.deepEqual(sent.map(wentTo), [
    "GET /v3/projects/tokyo-rain-123",
    "POST /v1/projects/415104041262/services/serviceusage.googleapis.com:enable",
  ]);
  assert.deepEqual(
    sent.map((request) => request.service),
    ["google-cloud", "google-cloud-enable"]
  );
  assert.deepEqual(
    sent.map((request) => request.account),
    ["second", "second"]
  );
  assert.deepEqual(sent[1]?.body, {});
});

test("twenty services use one batchEnable request", async () => {
  const { run, sent } = standIn(enabling, usage);
  const names = Array.from({ length: 20 }, (_, i) => `api${i}.googleapis.com`);
  const result = await run(
    call(enableServices, { project_id: "123", services: names })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(sent.map(wentTo), [
    "POST /v1/projects/123/services:batchEnable",
  ]);
  assert.deepEqual(sent[0]?.body, { serviceIds: names });
});

test("Service Usage operations keep the failure code and drop the error text", async () => {
  const { run, sent } = standIn(enabling, {
    ...usage,
    done: true,
    error: { code: 7, message: "unused" },
  });
  const result = await run(
    call(getOperation, { api: "service_usage", name: usage.name })
  );
  assert.equal(result._tag, "Success");
  assert.deepEqual(result.success, {
    ...usage,
    api: "service_usage",
    done: true,
    error: { code: 7 },
  });
  assert.deepEqual(sent.map(wentTo), ["GET /v1/operations/acf.p2-123"]);
  assert.equal(sent[0]?.service, "google-cloud-enable");
});

test("a refused write returns Connect's machine code without resending", async () => {
  const { run, sent } = withConnect(
    served,
    { body: { error: { status: "PERMISSION_DENIED" } }, status: 403 },
    { service: creation.service }
  );
  const result = await run(call(createProject, { project_id }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(refusedWith(result.failure), {
    code: "PERMISSION_DENIED",
    status: 403,
  });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]?.body, { projectId: project_id });
});

test("a mismatched project from Resource Manager stops enable before the write", async () => {
  const { run, sent } = standIn(projects, {
    ...project,
    projectId: "different-project",
  });
  const result = await run(
    call(enableServices, { project_id, services: ["drive.googleapis.com"] })
  );
  assert.equal(result._tag, "Failure");
  assert.equal(result.failure._tag, "UnexpectedAnswer");
  assert.deepEqual(sent.map(wentTo), ["GET /v3/projects/tokyo-rain-123"]);
});

test("listing resolves a project ID to the Resource Manager number", async () => {
  const { run, sent } = withConnect(
    served,
    (request) => ({
      body: request.service === projects.id ? project : {},
      status: 200,
    }),
    { service: services.service }
  );
  const result = await run(call(listServices, { project_id }));
  assert.equal(result._tag, "Success");
  assert.deepEqual(sent.map(wentTo), [
    "GET /v3/projects/tokyo-rain-123",
    "GET /v1/projects/415104041262/services?filter=state%3AENABLED&pageSize=25",
  ]);
});

test("ensuring the needed APIs reads every state in one request and switches on what is off in one batch", async () => {
  const answers = new Map<string, unknown>([
    [listAccounts.id, { accounts: [account("work")] }],
    [listClients.id, { clients: [client(CLIENT_ID)] }],
    [
      listRegistered.id,
      {
        services: ["gmail", "google-drive"].map((id) => ({
          accounts: [],
          id,
          name: id,
          sign_in_url: "http://127.0.0.1:3111/connect/start",
          suite: "google",
          suite_name: "Google",
          takes: "sign_in",
        })),
      },
    ],
  ]);
  const { run, sent } = withConnect(
    served,
    ({ method }) => ({
      body: method === "GET" ? {} : { ...usage, done: true },
      status: 200,
    }),
    {
      intercept: ({ functionId }, proceed) =>
        answers.has(functionId)
          ? Effect.succeed(answers.get(functionId))
          : proceed,
      service: enabling.service,
    }
  );
  const result = await run(call(ensureApis, {}));
  assert.equal(result._tag, "Success");
  const states = [
    "admin",
    "calendar-json",
    "cloudresourcemanager",
    "docs",
    "drive",
    "forms",
    "gmail",
    "health",
    "meet",
    "people",
    "photoslibrary",
    "photospicker",
    "serviceusage",
    "sheets",
    "slides",
    "youtube",
  ].map((api) => `names=projects/415104041262/services/${api}.googleapis.com`);
  assert.deepEqual(sent.map(wentTo), [
    `GET /v1/projects/415104041262/services:batchGet?${states.join("&")}&fields=services%28name%2Cstate%29`,
    "POST /v1/projects/415104041262/services:batchEnable",
  ]);
  assert.deepEqual(
    sent.map(({ service }) => service),
    ["google-cloud-services", "google-cloud-enable"]
  );
  assert.deepEqual(sent[1]?.body, {
    serviceIds: ["drive.googleapis.com", "gmail.googleapis.com"],
  });
});
