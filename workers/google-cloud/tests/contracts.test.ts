import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createProject,
  enableServices,
  getOperation,
  getProject,
  listProjects,
  listServices,
  setupOAuthClients,
} from "../src/contracts.ts";
import { creation, enabling, projects, services } from "../src/service.ts";
import { served } from "./harness.ts";

const project_id = "tokyo-rain-123";

test("Connect accepts all four opt-in Google descriptions, each limited to one API and scope", () => {
  const crm = "https://cloudresourcemanager.googleapis.com";
  const usage = "https://serviceusage.googleapis.com";
  for (const [source, base, scope] of [
    [projects, crm, "cloudplatformprojects.readonly"],
    [creation, crm, "cloudplatformprojects"],
    [services, usage, "cloud-platform.read-only"],
    [enabling, usage, "service.management"],
  ] as const) {
    const { service } = source;
    withConnect(served, { body: {}, status: 200 }, { service });
    assert.equal(service.api.base_url, base);
    assert.equal(service.suite?.id, "google");
    assert.equal(service.opt_in, true);
    assert.equal(service.auth.type, "oauth2");
    assert.deepEqual(service.auth.scopes, [
      "openid",
      "https://www.googleapis.com/auth/userinfo.email",
      `https://www.googleapis.com/auth/${scope}`,
    ]);
  }
});

test("only project creation and service enablement are writes, including for a named account", () => {
  for (const spec of [
    listProjects,
    getProject,
    listServices,
    getOperation,
    setupOAuthClients,
  ]) {
    assert.equal(spec.readOnly, true);
    assert.deepEqual(
      spec.guarding?.facts({ project_id, name: "operations/one" }),
      { effect: "read" }
    );
  }
  for (const spec of [createProject, enableServices]) {
    assert.equal(spec.readOnly, false);
    assert.equal(spec.onBehalf, "nobody_else");
    assert.deepEqual(
      spec.guarding?.facts({
        account: "second",
        project_id,
        services: ["drive.googleapis.com"],
      }),
      { account: "second", effect: "write" }
    );
  }
});

test("project IDs include both length boundaries", () => {
  for (const id of ["a-b123", "a".repeat(30)]) {
    assert.ok(Schema.is(createProject.input)({ project_id: id }));
    assert.ok(Schema.is(setupOAuthClients.input)({ project_id: id }));
  }
});

test("invalid project IDs never reach Google or a callback owner", async () => {
  const calls: string[] = [];
  const { run, sent } = withConnect(
    served,
    { body: {}, status: 200 },
    {
      intercept: ({ functionId }, proceed) => {
        calls.push(functionId);
        return proceed;
      },
    }
  );
  const invalid = [
    "abcde",
    "a".repeat(31),
    "1abcde",
    "abcDef",
    "abcde-",
    "abc_de",
    "abcdef&x=1",
    "abcdef#x",
    "abcdef/path",
    "abcdef%2F",
    "abcdef\n",
  ];
  const results = await Promise.all(
    invalid.flatMap((id) => [
      run(call(createProject, { project_id: id })),
      run(call(setupOAuthClients, { project_id: id })),
    ])
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" &&
        result.failure._tag === "CallFailed" &&
        result.failure.code === "invalid_input"
    );
  }
  assert.deepEqual(sent, []);
  assert.ok(calls.every((id) => id.startsWith("google-cloud::")));
});

test("malformed operations, parents and project paths are refused unsent", async () => {
  const { run, sent } = withConnect(served, { body: {}, status: 200 });
  const results = await Promise.all([
    run(call(getOperation, { name: "operations/../projects" })),
    run(call(getOperation, { name: "operations/a?x=b" })),
    run(call(createProject, { project_id, parent: "organizations/../1" })),
    run(call(getProject, { project_id: "projects/123" })),
    run(call(listServices, { project_id: "123/../abc" })),
    run(call(listProjects, { limit: 201 })),
    run(
      call(setupOAuthClients, {
        project_id,
        services: ["drive.googleapis.com?project=another"],
      })
    ),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" &&
        result.failure._tag === "CallFailed" &&
        result.failure.code === "invalid_input"
    );
  }
  assert.deepEqual(sent, []);
});

test("enable refuses malformed names and empty, duplicate or oversized batches before sending", async () => {
  const { run, sent } = withConnect(served, { body: {}, status: 200 });
  const invalid = [
    [],
    ["drive.googleapis.com", "drive.googleapis.com"],
    Array.from({ length: 21 }, (_, i) => `api${i}.googleapis.com`),
    ["drive.googleapis.com.example.com"],
    ["x.googleapIs.com"],
    ["-api.googleapis.com"],
    ["api-.googleapis.com"],
    ["a.b.googleapis.com"],
    ["drive.googleapis.com:enable"],
    ["drive.googleapis.com", "../drive.googleapis.com"],
  ];
  const results = await Promise.all(
    invalid.map(
      async (names) =>
        await run(call(enableServices, { project_id, services: names }))
    )
  );
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" &&
        result.failure._tag === "CallFailed" &&
        result.failure.code === "invalid_input"
    );
  }
  assert.deepEqual(sent, []);
});
