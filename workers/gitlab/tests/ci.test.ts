// Pipelines, jobs and their logs, search, and the way to the rest of the API.
import assert from "node:assert/strict";

import { UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  api,
  apiGet,
  jobArtifact,
  jobLog,
  listPipelines,
  NotOffered,
  runPipeline,
  searchCode,
  viewPipeline,
  viewRelease,
  viewJob,
} from "../src/contracts.ts";
import { logLines } from "../src/requests.ts";
import { gitlab, job, ok, pipeline, project } from "./fixtures.ts";

test("a pipeline's view carries its jobs, and a merge request's pipelines are its own list", async () => {
  const { run, sent } = gitlab((request) =>
    request.path.endsWith("/jobs")
      ? ok([job])
      : ok({ ...pipeline, duration: 300 })
  );
  const result = await run(
    call(viewPipeline, { pipeline_id: 900, project: "team/engine" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.jobs[0]?.failure_reason, "script_failure");
  assert.equal(sent.length, 2);
  const forMr = gitlab(ok([pipeline]));
  await forMr.run(call(listPipelines, { mr: 12, project: "42" }));
  assert.equal(
    forMr.sent[0]?.path,
    "/api/v4/projects/42/merge_requests/12/pipelines"
  );
});

test("running a pipeline sends variables as GitLab takes them", async () => {
  const { run, sent } = gitlab(ok(pipeline));
  await run(
    call(runPipeline, {
      project: "42",
      ref: "main",
      variables: { DEPLOY: "1" },
    })
  );
  assert.deepEqual(sent[0]?.body, {
    ref: "main",
    variables: [{ key: "DEPLOY", value: "1" }],
  });
});

test("a job's log reads as on its page: no colours, no section markers, the last lines", () => {
  const raw = [
    "\u001B[0Ksection_start:1700000000:prepare[collapsed=true]\r\u001B[0K\u001B[36;1mPreparing\u001B[0;m",
    "Downloading 10%\rDownloading 100%",
    "\u001B[31;1mERROR: tests failed\u001B[0;m\r",
    "\u001B[0Ksection_end:1700000001:prepare\r\u001B[0K",
    "",
  ].join("\n");
  assert.deepEqual(logLines(raw), [
    "Preparing",
    "Downloading 100%",
    "ERROR: tests failed",
    "",
  ]);
});

test("gitlab::job::log returns the end of the log, as many lines as the setting says", async () => {
  const { run, sent } = gitlab(
    {
      body: "one\ntwo\nthree\nfour\n",
      content_type: "text/plain",
      status: 200,
    },
    { logLines: 2 }
  );
  const result = await run(call(jobLog, { job_id: 5001, project: "42" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    log: "three\nfour",
    total_lines: 4,
    truncated: true,
  });
  assert.equal(sent[0]?.path, "/api/v4/projects/42/jobs/5001/trace");
  const all = await run(
    call(jobLog, { job_id: 5001, lines: 100, project: "42" })
  );
  assert.ok(all._tag === "Success" && !all.success.truncated);
});

test("an artifact's path keeps its folders, each part encoded", async () => {
  const { run, sent } = gitlab((request) => ({
    body:
      request.answer === "base64"
        ? Buffer.from("ok 12 tests").toString("base64")
        : "",
    content_type: "text/plain",
    status: 200,
  }));
  const result = await run(
    call(jobArtifact, {
      job_id: 5001,
      path: "reports/junit report.xml",
      project: "42",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    [result.success.encoding, result.success.content],
    ["text", "ok 12 tests"]
  );
  assert.equal(
    sent[0]?.path,
    "/api/v4/projects/42/jobs/5001/artifacts/reports/junit%20report.xml"
  );
});

test("code search goes to the project, group or all of GitLab", async () => {
  const hit = {
    data: "const a = 1",
    path: "src/a.ts",
    project_id: 42,
    ref: "main",
    startline: 3,
  };
  const places = [
    [{ project: "team/engine" }, "/api/v4/projects/team%2Fengine/search"],
    [{ group: "team" }, "/api/v4/groups/team/search"],
    [{}, "/api/v4/search"],
  ] as const;
  await Promise.all(
    places.map(async ([where, path]) => {
      const { run, sent } = gitlab(ok([hit]));
      const result = await run(
        call(searchCode, { query: "const a", ...where })
      );
      assert.ok(result._tag === "Success");
      assert.equal(sent[0]?.path, path);
      assert.equal(sent[0]?.query?.scope, "blobs");
    })
  );
  const both = gitlab(ok([]));
  const refused = await both.run(
    call(searchCode, { group: "team", project: "team/engine", query: "x" })
  );
  assert.equal(refused._tag, "Failure");
});

test("gitlab::api::get reaches any endpoint, passes GitLab's status on, and withholds credentials", async () => {
  const { run, sent } = gitlab({
    body: [{ key: "DEPLOY_KEY", masked: true, value: "s3cr3t" }],
    headers: {
      link: '<https://gitlab.example.com/api/v4/x?page=2>; rel="next"',
    },
    status: 200,
  });
  const result = await run(
    call(apiGet, {
      path: "/api/v4/projects/42/variables",
      query: { page: "1" },
    })
  );
  assert.ok(result._tag === "Success");
  assert.ok(!JSON.stringify(result.success).includes("s3cr3t"));
  assert.match(result.success.headers.link ?? "", /rel="next"/u);
  assert.equal(sent[0]?.method, "GET");
  const missing = gitlab({ body: { message: "404 Not found" }, status: 404 });
  const answered = await missing.run(
    call(apiGet, { path: "/api/v4/projects/9/wikis" })
  );
  assert.ok(answered._tag === "Success" && answered.success.status === 404);
});

test("gitlab::api sends the path it was given byte for byte: an encoded / in an id, a %2E in a file's path", async () => {
  const paths = [
    "/api/v4/projects/group%2Fproject/wikis",
    "/api/v4/projects/group%2Fproject/repository/files/lib%2Fclass%2Erb/raw",
    "/api/v4/projects/team%2Fengine/wikis/a%20page",
  ];
  const { run, sent } = gitlab({ body: [], status: 200 });
  const result = await run(
    Effect.all(paths.map((path) => call(apiGet, { path })))
  );
  assert.ok(result._tag === "Success", String(result));
  const viaApi = await run(call(api, { method: "GET", path: paths[1] ?? "" }));
  assert.ok(viaApi._tag === "Success", String(viaApi));
  assert.deepEqual(
    sent.map((each) => each.path),
    [...paths, paths[1]]
  );
});

test("gitlab::api stays inside GitLab's API", async () => {
  const outside = [
    "/oauth/token",
    "/api/v4/../../oauth/token",
    "/api/v4/projects/%2e%2e/x",
    "/api/v5/x",
    "/api/v4/x?private_token=a",
    "/api/v4/a\\b",
    "/api/v4/.%2e/.%2e/oauth/token/info",
    "/api/v4/%2e./x",
    "/api/v4/%2E%2E/x",
    "/api/v4/./x",
  ];
  await Promise.all(
    outside.map(async (path) => {
      const { run, sent } = gitlab(ok(project));
      const result = await run(call(api, { method: "POST", path }));
      assert.equal(result._tag, "Failure", path);
      assert.equal(sent.length, 0, path);
    })
  );
  const { run, sent } = gitlab(ok({ data: {} }));
  const result = await run(
    call(api, {
      body: { query: "{ currentUser { username } }" },
      method: "POST",
      path: "/api/graphql",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(sent[0]?.path, "/api/graphql");
});

test("gitlab::api::get reads REST only: GraphQL, secure files and Terraform state need approval", async () => {
  const blocked = [
    "/api/graphql",
    "/api/v4/projects/42/secure_files/3/download",
    "/api/v4/projects/42/terraform/state/production",
  ];
  await Promise.all(
    blocked.map(async (path) => {
      const { run, sent } = gitlab(ok({}));
      const result = await run(call(apiGet, { path }));
      assert.equal(result._tag, "Failure", path);
      assert.equal(sent.length, 0, path);
    })
  );
});

test("a job that has not started has an empty log, not two quote marks", async () => {
  const { run } = gitlab({ body: null, status: 200 });
  const result = await run(call(jobLog, { job_id: 5001, project: "42" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    log: "",
    total_lines: 0,
    truncated: false,
  });
});

test("a pipeline's view reads every page of its jobs, following the next page GitLab names", async () => {
  const many = Array.from({ length: 100 }, (_, index) => ({
    ...job,
    id: index + 1,
  }));
  const next =
    '<https://gitlab.example.com/api/v4/projects/42/pipelines/900/jobs?page=2&per_page=100>; rel="next"';
  const { run, sent } = gitlab((request) => {
    if (!request.path.endsWith("/jobs")) {
      return ok(pipeline);
    }
    return request.query?.page === "1"
      ? { ...ok(many), headers: { link: next } }
      : ok([job]);
  });
  const result = await run(
    call(viewPipeline, { pipeline_id: 900, project: "42" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.jobs.length, 101);
  assert.equal(result.success.more_jobs, false);
  assert.equal(sent.filter(({ path }) => path.endsWith("/jobs")).length, 2);
  const mixed = gitlab(ok([]));
  const refused = await mixed.run(
    call(listPipelines, { mr: 12, project: "42", ref: "main" })
  );
  assert.equal(refused._tag, "Failure");
});

test("connect withholds credentials by endpoint, and leaves fields that only share their names", async () => {
  const answers: Record<string, unknown> = {
    "/api/v4/projects/42": { id: 42, runners_token: "GR-secret" },
    "/api/v4/projects/42/repository/files/renovate.json/raw": {
      token: "kept",
      value: 3,
    },
    "/api/v4/projects/42/triggers": [{ id: 1, token: "trigger-secret" }],
    "/api/v4/projects/42/variables": [{ key: "A", value: "var-secret" }],
    "/api/v4/projects/team%2Fsub%2Fengine/variables/A": {
      key: "A",
      value: "var-secret",
    },
    "/api/v4/projects/42/dora/metrics": [{ date: "2026-12-01", value: 4 }],
    "/api/v4/applications": [{ id: 1, secret: "app-secret" }],
    "/api/v4/users/7/custom_attributes": [{ key: "team", value: "core" }],
    "/api/v4/users/7/whatever": { access_token: "oauth-secret" },
    "/api/v4/application/settings": {
      akismet_api_key: "akismet-secret",
      home_page_url: "x",
    },
  };
  const { run } = gitlab((request) => ok(answers[request.path]));
  const read = async (path: string) => {
    const result = await run(call(apiGet, { path }));
    assert.ok(result._tag === "Success", path);
    return JSON.stringify(result.success.body);
  };
  const secrets = [
    ["/api/v4/projects/42", "GR-secret"],
    ["/api/v4/projects/42/triggers", "trigger-secret"],
    ["/api/v4/projects/42/variables", "var-secret"],
    ["/api/v4/projects/team%2Fsub%2Fengine/variables/A", "var-secret"],
    ["/api/v4/applications", "app-secret"],
    ["/api/v4/users/7/whatever", "oauth-secret"],
    ["/api/v4/application/settings", "akismet-secret"],
  ] as const;
  const bodies = await Promise.all(
    secrets.map(async ([path]) => await read(path))
  );
  for (const [index, [path, secret]] of secrets.entries()) {
    assert.ok(!(bodies[index] ?? secret).includes(secret), path);
  }
  assert.match(
    await read("/api/v4/projects/42/repository/files/renovate.json/raw"),
    /"token":"kept","value":3/u
  );
  assert.match(await read("/api/v4/projects/42/dora/metrics"), /"value":4/u);
  assert.match(
    await read("/api/v4/users/7/custom_attributes"),
    /"value":"core"/u
  );
});

test("a GraphQL request that selects a credential, or cannot be read for certain, is refused before it is sent", async () => {
  const refused: { body?: unknown; query?: Record<string, string> }[] = [
    // Aliases, fragments defined after use, inline fragments, keyword fragment names.
    {
      body: {
        query:
          '{ project(fullPath: "a/b") { ciVariables { nodes { key v: value } } } }',
      },
    },
    { body: { query: "query Q { currentUser { feed: feedToken } }" } },
    {
      body: {
        query:
          'mutation { personalAccessTokenCreate(input: {name: "x"}) { token } }',
      },
    },
    {
      body: {
        query:
          '{ project(fullPath: "x") { ...F } } fragment F on Project { runnersToken }',
      },
    },
    { body: { query: "{ a { ... on CiProjectVariable { value } } }" } },
    {
      body: {
        query:
          "{ a { ...query value } } fragment query on CiProjectVariable { id }",
      },
    },
    {
      body: {
        query: "{ a { ...mutation value } } fragment mutation on X { id }",
      },
    },
    {
      body: {
        query:
          "{ settings { smtpPassword clientSecret privateKey cubeApiKey } }",
      },
    },
    // A batch with one bad document.
    {
      body: [
        { query: "{ currentUser { username } }" },
        { query: "{ x { token } }" },
      ],
    },
    // What GitLab would read another way: _json, a query in the address beside a body.
    {
      body: { _json: [{ query: "{ x { value } }" }], query: "{ __typename }" },
    },
    { body: { query: "{ __typename }" }, query: { query: "{ x { value } }" } },
    { query: { "_json[][query]": "{ x { value } }", query: "{ __typename }" } },
    // Not GraphQL, or no query at all.
    { body: { query: "{ unclosed" } },
    { body: "{ x { value } }" },
    { body: {} },
  ];
  await Promise.all(
    refused.map(async (request) => {
      const { run, sent } = gitlab(ok({ data: {} }));
      const result = await run(
        call(api, { ...request, method: "POST", path: "/api/graphql" })
      );
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered,
        JSON.stringify(request)
      );
      assert.equal(sent.length, 0, JSON.stringify(request));
    })
  );
  // Arguments, variables, directives, aliases and type names that look like credentials are not
  // the fields selected.
  const allowed = [
    "{ currentUser { username } }",
    "query Q($value: String, $token: String) { project(fullPath: $value) @include(if: true) { name ... on Project { id } } }",
    '{ issues(search: "token value secret") { nodes { title } } }',
    "fragment T on PersonalAccessToken { id name } { currentUser { id ...T } }",
    '{ project(fullPath: "a/b") { token: name } }',
  ];
  await Promise.all(
    allowed.map(async (query) => {
      const { run, sent } = gitlab(ok({ data: {} }));
      const result = await run(
        call(api, { body: { query }, method: "POST", path: "/api/graphql" })
      );
      assert.ok(result._tag === "Success", query);
      assert.equal(sent.length, 1, query);
    })
  );
});

test("a credential endpoint spelled so connect would not see it is refused", async () => {
  const spelled = [
    "/api/v4/projects/42/variables.json",
    "/api/v4/projects/42/triggers.json",
    "/api/v4/admin%2Fci%2Fvariables",
    "/api/v4/user%2Fpersonal_access_tokens",
    "/api/v4/application%2Fsettings.json",
    "/api/v4/projects/42/variables.JSON",
  ];
  await Promise.all(
    spelled.map(async (path) => {
      const { run, sent } = gitlab(ok([]));
      const result = await run(call(apiGet, { path }));
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered,
        path
      );
      assert.equal(sent.length, 0, path);
    })
  );
  // A group or project by its encoded path, and a file called something.json, are fine.
  const plain = [
    "/api/v4/projects/team%2Fengine/variables",
    "/api/v4/projects/42/repository/files/package.json",
    // An id holding an encoded / is one segment to GitLab, whatever its last word.
    "/api/v4/projects/platform%2Fservices/issues",
    "/api/v4/projects/infra%2Frunners/merge_requests",
    "/api/v4/groups/acme%2Fapplications/members",
    "/api/v4/projects/1%2Fvariables.json",
  ];
  await Promise.all(
    plain.map(async (path) => {
      const { run, sent } = gitlab(ok({}));
      await run(call(apiGet, { path }));
      assert.equal(sent.length, 1, path);
    })
  );
});

test("a request that would carry a credential, or read secrets whole, is refused before it is sent", async () => {
  const refused = [
    {
      body: { key: "DEPLOY", value: "s3cr3t" },
      method: "POST",
      path: "/api/v4/projects/42/variables",
    },
    {
      body: { password: "p", webhook: "x" },
      method: "PUT",
      path: "/api/v4/projects/42/integrations/jira",
    },
    {
      body: { email: "a@example.com", password: "p" },
      method: "POST",
      path: "/api/v4/users",
    },
    {
      method: "PUT",
      path: "/api/v4/projects/42/variables/DEPLOY",
      query: { value: "s3cr3t" },
    },
    {
      body: {
        query:
          'mutation { ciVariableCreate(input: {key: "A", value: "s3cr3t"}) { errors } }',
      },
      method: "POST",
      path: "/api/graphql",
    },
    {
      body: {
        query: "mutation M($i: X!) { integrationUpdate(input: $i) { errors } }",
        variables: { i: { password: "p" } },
      },
      method: "POST",
      path: "/api/graphql",
    },
    { method: "GET", path: "/api/v4/projects/42/secure_files/3/download" },
    { method: "GET", path: "/api/v4/projects/42/terraform/state/production" },
  ] as const;
  await Promise.all(
    refused.map(async (request) => {
      const { run, sent } = gitlab(ok({}));
      const result = await run(call(api, request));
      assert.equal(result._tag, "Failure", JSON.stringify(request));
      assert.equal(sent.length, 0, JSON.stringify(request));
    })
  );
  // Ordinary writes pass, a value outside a credential endpoint included.
  const passed = [
    {
      body: { description: "token and value in prose", title: "x" },
      method: "POST",
      path: "/api/v4/projects/42/issues",
    },
    {
      body: { key: "team", value: "core" },
      method: "PUT",
      path: "/api/v4/users/7/custom_attributes/team",
    },
  ] as const;
  await Promise.all(
    passed.map(async (request) => {
      const { run, sent } = gitlab(ok({}));
      const result = await run(call(api, request));
      assert.ok(result._tag === "Success", JSON.stringify(request));
      assert.equal(sent.length, 1, JSON.stringify(request));
    })
  );
});

test("a credential of any shape in what gitlab::api sends is refused before it is sent", async () => {
  const refused = [
    // A webhook's secret token, its URL variables and its custom headers.
    {
      body: { token: "hook-secret", url: "https://ci.example.com/hook" },
      method: "POST",
      path: "/api/v4/projects/42/hooks",
    },
    {
      body: {
        url: "https://ci.example.com/{k}",
        url_variables: [{ key: "k", value: "v" }],
      },
      method: "POST",
      path: "/api/v4/projects/42/hooks",
    },
    {
      body: { custom_headers: [{ key: "Authorization", value: "Bearer x" }] },
      method: "PUT",
      path: "/api/v4/projects/42/hooks/3",
    },
    // An address with a login: an import, a push mirror, a pull mirror.
    {
      body: {
        // check-public: allow-next-line a made-up address with a login, which the test proves is refused
        import_url: "https://user:pass@git.example.com/a.git",
        name: "a",
      },
      method: "POST",
      path: "/api/v4/projects",
    },
    {
      // check-public: allow-next-line a made-up address with a login, which the test proves is refused
      body: { url: "https://user:pass@git.example.com/a.git" },
      method: "POST",
      path: "/api/v4/projects/42/remote_mirrors",
    },
    {
      // check-public: allow-next-line a made-up address with a login, which the test proves is refused
      body: { mirror: true, import_url: "https://token@git.example.com/a.git" },
      method: "PUT",
      path: "/api/v4/projects/42",
    },
    // A runner's registration token, a deploy token's, integrations' keys and addresses.
    {
      body: { description: "r", token: "glrt-registration" },
      method: "POST",
      path: "/api/v4/runners",
    },
    {
      body: { api_key: "k", url: "https://errors.example.com" },
      method: "PUT",
      path: "/api/v4/projects/42/integrations/datadog",
    },
    {
      body: { webhook: "https://hooks.slack.example.com/T/B/x" },
      method: "PUT",
      path: "/api/v4/projects/42/integrations/slack",
    },
    {
      body: { client_secret: "s", app_id: "a" },
      method: "PUT",
      path: "/api/v4/projects/42/integrations/x",
    },
    // A CI/CD variable's value, in a body or a query.
    {
      body: { key: "A", value: "s3cr3t" },
      method: "POST",
      path: "/api/v4/groups/7/variables",
    },
    {
      method: "PUT",
      path: "/api/v4/projects/42/variables/A",
      query: { value: "s3cr3t" },
    },
  ] as const;
  await Promise.all(
    refused.map(async (request) => {
      const { run, sent } = gitlab(ok({}));
      const result = await run(call(api, request));
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered,
        JSON.stringify(request)
      );
      assert.equal(sent.length, 0, JSON.stringify(request));
    })
  );
  // An address without a login, and words in prose, pass.
  const passed = [
    {
      body: { import_url: "https://git.example.com/public.git", name: "a" },
      method: "POST",
      path: "/api/v4/projects",
    },
    {
      body: { push_events: true, url: "https://ci.example.com/hook" },
      method: "POST",
      path: "/api/v4/projects/42/hooks",
    },
    {
      body: { body: "rotate the token, the password is in the vault" },
      method: "POST",
      path: "/api/v4/projects/42/issues/3/notes",
    },
  ] as const;
  await Promise.all(
    passed.map(async (request) => {
      const { run, sent } = gitlab(ok({}));
      const result = await run(call(api, request));
      assert.ok(result._tag === "Success", JSON.stringify(request));
      assert.equal(sent.length, 1, JSON.stringify(request));
    })
  );
});

test("an artifact path with an empty part, and a tag or ref of ., fail as typed failures before anything is sent", async () => {
  const { run, sent } = gitlab(ok({}));
  const results = await run(
    Effect.all([
      Effect.result(
        call(jobArtifact, {
          job_id: 5001,
          path: "reports//a.xml",
          project: "42",
        })
      ),
      Effect.result(
        call(jobArtifact, { job_id: 5001, path: "reports/", project: "42" })
      ),
      Effect.result(call(viewRelease, { project: "42", tag: "." })),
      Effect.result(call(viewJob, { job_id: 5001, project: "." })),
    ])
  );
  assert.ok(results._tag === "Success", String(results));
  for (const each of results.success) {
    assert.equal(each._tag, "Failure");
  }
  assert.deepEqual(sent, []);
});

test("a short jobs page can name page seven and a full final page ends the read", async () => {
  const { run, sent } = gitlab(({ path, query }) => {
    if (!path.endsWith("/jobs")) {
      return ok(pipeline);
    }
    if (query?.page === "1") {
      return { ...ok([job]), headers: { link: '</jobs?page=7>; rel="next"' } };
    }
    return query?.page === "7"
      ? ok(Array.from({ length: 100 }, (_, id) => ({ ...job, id: id + 1 })))
      : ok([]);
  });
  const result = await run(
    call(viewPipeline, { pipeline_id: 900, project: "42" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.jobs.length, 101);
  assert.equal(result.success.more_jobs, false);
  assert.deepEqual(
    sent
      .filter(({ path }) => path.endsWith("/jobs"))
      .map(({ query }) => query?.page),
    ["1", "7"]
  );
});

test("a malformed next link cannot make a full jobs page look complete", async () => {
  const { run } = gitlab(({ path }) =>
    path.endsWith("/jobs")
      ? {
          ...ok(Array.from({ length: 100 }, () => job)),
          headers: {
            link: '<jobs?page=2; rel="next", <jobs?page=9>; rel="last"',
          },
        }
      : ok(pipeline)
  );
  const result = await run(
    call(viewPipeline, { pipeline_id: 900, project: "42" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
});
