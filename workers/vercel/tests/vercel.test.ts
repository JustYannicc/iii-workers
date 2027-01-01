// The functions on a test worker with a stand-in for connect: what they ask connect to send, and
// what they make of answers shaped as Vercel's API reference shows them. No engine, no connect,
// no Vercel.
import assert from "node:assert/strict";

import { refusedWith, withConnect as connectStandIn } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import {
  deploymentEvents,
  getDeployment,
  getProject,
  getUser,
  listDeployments,
  listEnv,
  listProjects,
  listTeams,
  ServiceRefused,
} from "../src/contracts.ts";
import {
  deploymentEventsLive,
  getDeploymentLive,
  getProjectLive,
  getUserLive,
  listDeploymentsLive,
  listEnvLive,
  listProjectsLive,
  listTeamsLive,
} from "../src/functions.ts";
import { vercel } from "../src/service.ts";

test("Vercel declares opaque user ids for the token check", () => {
  assert.deepEqual(vercel.service.identity, {
    id: "user.id",
    name: "user.email",
    opaque_id: true,
    path: "/v2/user",
  });
});

const withConnect = (answer: Answer | ((sent: Sent) => Answer)) =>
  connectStandIn(
    serve(
      getUserLive,
      listTeamsLive,
      listProjectsLive,
      getProjectLive,
      listDeploymentsLive,
      getDeploymentLive,
      deploymentEventsLive,
      listEnvLive
    ),
    answer
  );

const ok = (body: unknown): Answer => ({ body, status: 200 });

test("the user is read from /v2/user and keeps the contract's fields", async () => {
  const { run, sent } = withConnect(
    ok({
      user: {
        avatar: null,
        defaultTeamId: "team_a1",
        email: "ada@example.com",
        id: "u1",
        name: "Ada",
        resourceConfig: {},
        username: "ada",
      },
    })
  );
  const result = await run(call(getUser, { account: "work" }));
  assert.deepEqual(sent, [
    { account: "work", method: "GET", path: "/v2/user", service: "vercel" },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    defaultTeamId: "team_a1",
    email: "ada@example.com",
    id: "u1",
    name: "Ada",
    username: "ada",
  });
});

test("teams come in pages: the cursor is Vercel's until, and its next marker becomes next_cursor", async () => {
  const { run, sent } = withConnect(
    ok({
      pagination: { count: 2, next: 1_700_000_000_000, prev: null },
      teams: [
        { createdAt: 1, id: "team_a1", limited: false, name: "A", slug: "a" },
        { createdAt: 2, id: "team_b2", limited: true, name: null, slug: "b" },
      ],
    })
  );
  const result = await run(call(listTeams, { cursor: "1800000000000" }));
  assert.deepEqual(sent[0]?.query, { limit: "20", until: "1800000000000" });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_cursor, "1700000000000");
  assert.deepEqual(
    result.success.teams.map(({ slug }) => slug),
    ["a", "b"]
  );
});

test("a team named by slug is sent as slug, one named by id as teamId, and none as neither", async () => {
  const { run, sent } = withConnect(
    ok({ pagination: { count: 0, next: null, prev: null }, projects: [] })
  );
  await run(call(listProjects, { search: "shop", team: "acme" }));
  await run(call(listProjects, { team: "team_a1" }));
  await run(call(listProjects, {}));
  assert.deepEqual(
    sent.map(({ query }) => query),
    [
      { limit: "20", search: "shop", slug: "acme" },
      { limit: "20", teamId: "team_a1" },
      { limit: "20" },
    ]
  );
  assert.ok(sent.every(({ path }) => path === "/v10/projects"));
});

const PROJECT = {
  accountId: "team_a1",
  createdAt: 10,
  env: [{ key: "DATABASE_URL", type: "encrypted", value: "[withheld]" }],
  framework: "nextjs",
  id: "prj_1",
  latestDeployments: [
    {
      createdAt: 20,
      id: "dpl_1",
      readyState: "READY",
      url: "shop-1.vercel.app",
    },
  ],
  link: {
    deployHooks: "[withheld]",
    org: "acme",
    productionBranch: "main",
    repo: "shop",
    type: "github",
  },
  name: "shop",
  nodeVersion: "24.x",
  targets: {
    production: {
      createdAt: 20,
      id: "dpl_1",
      readyState: "READY",
      url: "shop-1.vercel.app",
    },
  },
};

test("a project's continuation token is passed back as from, and its variables never come out", async () => {
  const { run, sent } = withConnect(
    ok({
      pagination: { count: 1, next: "tok_2", prev: null },
      projects: [PROJECT],
    })
  );
  const result = await run(call(listProjects, { cursor: "tok_1", limit: 5 }));
  assert.deepEqual(sent[0]?.query, { from: "tok_1", limit: "5" });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_cursor, "tok_2");
  const [project] = result.success.projects;
  assert.equal(project?.name, "shop");
  assert.equal(project?.targets?.production?.id, "dpl_1");
  assert.deepEqual(project?.link, {
    org: "acme",
    productionBranch: "main",
    repo: "shop",
    type: "github",
  });
  assert.ok(!("env" in (project ?? {})));
});

test("a project is read by name, with the name passed through encodeURIComponent", async () => {
  const { run, sent } = withConnect(ok(PROJECT));
  const result = await run(
    call(getProject, { project: "shop.web", team: "acme" })
  );
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: "/v9/projects/shop.web",
      query: { slug: "acme" },
      service: "vercel",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.id, "prj_1");
});

test("names that would move the request elsewhere are refused by the contract", () => {
  const valid = Schema.is(getProject.input);
  assert.equal(valid({ project: "shop" }), true);
  for (const project of ["..", ".", "a/b", "a?b", ""]) {
    assert.equal(valid({ project }), false, project);
  }
  assert.equal(
    Schema.is(getDeployment.input)({ deployment: "shop-1.vercel.app" }),
    true
  );
});

test("deployments are listed newest first with their id and commit, whatever git host", async () => {
  const { run, sent } = withConnect(
    ok({
      deployments: [
        {
          created: 30,
          createdAt: 30,
          creator: { email: "ada@example.com", uid: "u1", username: "ada" },
          id: "dpl_2",
          inspectorUrl: "https://vercel.com/acme/shop/2",
          meta: {
            githubCommitAuthorName: "Ada",
            githubCommitMessage: "Fix the cart",
            githubCommitRef: "main",
            githubCommitSha: "abc123",
          },
          name: "shop",
          projectId: "prj_1",
          readyState: "ERROR",
          target: "production",
          uid: "dpl_2",
          url: "shop-2.vercel.app",
        },
        {
          created: 20,
          createdAt: 20,
          creator: { uid: "u1" },
          id: "dpl_1",
          inspectorUrl: null,
          meta: { gitlabCommitRef: "feature" },
          name: "shop",
          projectId: "prj_1",
          readyState: "READY",
          target: null,
          uid: "dpl_1",
          url: "shop-1.vercel.app",
        },
      ],
      pagination: { count: 2, next: 20, prev: null },
    })
  );
  const result = await run(
    call(listDeployments, {
      branch: "main",
      cursor: "40",
      project: "shop",
      state: "ERROR",
      target: "production",
      team: "team_a1",
    })
  );
  assert.deepEqual(sent[0]?.query, {
    branch: "main",
    limit: "20",
    projectId: "shop",
    state: "ERROR",
    target: "production",
    teamId: "team_a1",
    until: "40",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.next_cursor, "20");
  const [failed, ready] = result.success.deployments;
  assert.equal(failed?.id, "dpl_2");
  assert.deepEqual(failed?.commit, {
    message: "Fix the cart",
    ref: "main",
    sha: "abc123",
  });
  assert.deepEqual(failed?.creator, { uid: "u1", username: "ada" });
  assert.deepEqual(ready?.commit, { ref: "feature" });
});

test("a deployment is read by its address; one without a commit has none", async () => {
  const { run, sent } = withConnect(
    ok({
      alias: ["shop.example.com"],
      aliasAssigned: true,
      createdAt: 30,
      errorMessage: 'Command "pnpm build" exited with 1',
      errorStep: "build",
      id: "dpl_2",
      name: "shop",
      readyState: "ERROR",
      regions: ["fra1"],
      url: "shop-2.vercel.app",
    })
  );
  const result = await run(
    call(getDeployment, { deployment: "shop-2.vercel.app" })
  );
  assert.equal(sent[0]?.path, "/v13/deployments/shop-2.vercel.app");
  assert.deepEqual(sent[0]?.query, {});
  assert.ok(result._tag === "Success");
  assert.equal(result.success.errorStep, "build");
  assert.ok(!("commit" in result.success));
});

test("the build log is read from the end by default, without following, and comes out oldest first", async () => {
  const { run, sent } = withConnect(
    ok([
      { created: 3, payload: { text: "Error: exited with 1" }, type: "stderr" },
      {
        created: 2,
        info: { name: "build", type: "build" },
        level: "error",
        text: "Type error",
        type: "stderr",
      },
      { created: 1, payload: { text: "Running pnpm build" }, type: "command" },
      { created: 0, type: "deployment-state" },
    ])
  );
  const result = await run(
    call(deploymentEvents, { deployment: "dpl_2", limit: 4 })
  );
  assert.deepEqual(sent[0], {
    method: "GET",
    path: "/v3/deployments/dpl_2/events",
    query: { direction: "backward", follow: "0", limit: "4" },
    service: "vercel",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.more, true);
  assert.equal(result.success.more_direction, "earlier");
  assert.equal(result.success.boundary, 0);
  assert.deepEqual(result.success.events, [
    { created: 0, type: "deployment-state" },
    { created: 1, text: "Running pnpm build", type: "command" },
    { created: 2, level: "error", text: "Type error", type: "stderr" },
    { created: 3, text: "Error: exited with 1", type: "stderr" },
  ]);
});

test("read from the start, the build log keeps Vercel's order", async () => {
  const { run, sent } = withConnect(
    ok([
      { created: 0, text: "Cloning", type: "stdout" },
      { created: 1, text: "Installing", type: "stdout" },
    ])
  );
  const result = await run(
    call(deploymentEvents, { deployment: "dpl_2", from: "start" })
  );
  assert.deepEqual(sent[0]?.query, {
    direction: "forward",
    follow: "0",
    limit: "200",
  });
  assert.ok(result._tag === "Success");
  assert.equal(result.success.more, false);
  assert.equal(result.success.more_direction, undefined);
  assert.deepEqual(
    result.success.events.map(({ text }) => text),
    ["Cloning", "Installing"]
  );
});

test("an alias-assigned event, which has date instead of created, does not break the log", async () => {
  const { run } = withConnect(
    ok([
      {
        alias: ["shop.example.com"],
        aliasError: null,
        date: 5,
        deploymentId: "dpl_2",
        type: "alias-assigned",
      },
      { created: 4, payload: { text: "Build Completed" }, type: "stdout" },
    ])
  );
  const result = await run(call(deploymentEvents, { deployment: "dpl_2" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.events, [
    { created: 4, text: "Build Completed", type: "stdout" },
    { created: 5, type: "alias-assigned" },
  ]);
});

test("variables set only for custom environments say which, and hidden production ones are counted", async () => {
  const { run } = withConnect(
    ok({
      envs: [
        {
          customEnvironmentIds: ["env_staging"],
          key: "STAGING_ONLY",
          type: "encrypted",
          value: "[withheld]",
          vsmValue: "[withheld]",
        },
      ],
      hiddenProductionEnvCount: 2,
    })
  );
  const result = await run(call(listEnv, { project: "shop" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    env: [
      {
        customEnvironmentIds: ["env_staging"],
        key: "STAGING_ONLY",
        target: [],
        type: "encrypted",
      },
    ],
    hiddenProductionEnvCount: 2,
  });
});

test("environment variables are listed by name and environment, never with a value", async () => {
  const { run, sent } = withConnect(
    ok({
      envs: [
        {
          id: "e1",
          key: "DATABASE_URL",
          target: ["production", "preview"],
          type: "encrypted",
          value: "[withheld]",
        },
        {
          decrypted: false,
          id: "e2",
          key: "NEXT_PUBLIC_SITE",
          target: "development",
          type: "plain",
          value: "[withheld]",
        },
        {
          key: "VERCEL_URL",
          system: true,
          type: "system",
          value: "[withheld]",
        },
      ],
    })
  );
  const result = await run(call(listEnv, { project: "prj_1", team: "acme" }));
  assert.equal(sent[0]?.path, "/v10/projects/prj_1/env");
  assert.deepEqual(sent[0]?.query, { slug: "acme" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.env, [
    {
      id: "e1",
      key: "DATABASE_URL",
      target: ["production", "preview"],
      type: "encrypted",
    },
    {
      id: "e2",
      key: "NEXT_PUBLIC_SITE",
      target: ["development"],
      type: "plain",
    },
    { key: "VERCEL_URL", target: [], type: "system" },
  ]);
  assert.ok(!JSON.stringify(result.success).includes("withheld"));
});

test("a project with one variable may be answered with the variable itself", async () => {
  const { run } = withConnect(
    ok({
      key: "ONLY",
      target: ["production"],
      type: "sensitive",
      value: "[withheld]",
    })
  );
  const result = await run(call(listEnv, { project: "shop" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.env, [
    { key: "ONLY", target: ["production"], type: "sensitive" },
  ]);
});

test("an answer Vercel refuses reaches the caller as a typed failure with its status", async () => {
  const { run } = withConnect({
    body: {
      error: {
        code: "forbidden",
        message:
          'Not authorized: Trying to access resource under scope "acme".',
      },
    },
    status: 403,
  });
  const result = await run(call(getProject, { project: "shop", team: "acme" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "Not authorized" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 403,
  });
  assert.ok(!result.failure.message.includes("Not authorized"));
});
