// Files in and out, to-dos, variables, and the functions that refuse with their route.
import assert from "node:assert/strict";
import { test } from "node:test";

import { AnswerTooLarge } from "connect/service";
import { call } from "iii-effect";

import {
  changePassword,
  commitFiles,
  createToken,
  createUpload,
  downloadArtifacts,
  jobLog,
  jobTerminal,
  listTodos,
  listVariables,
  NotOffered,
  NotPossible,
  setVariable,
  signIn,
  twoFactor,
  watchProject,
} from "../src/contracts.ts";
import { gitlab, ok, user } from "./fixtures.ts";

const tooLarge = new AnswerTooLarge({
  bytes: 20_000_000,
  most: 10_485_760,
  service: "gitlab",
});

await test("an attachment goes up as one multipart form with the file as its file part", async () => {
  const uploaded = {
    alt: "shot",
    full_path: "/-/project/42/uploads/abc/shot.png",
    markdown: "![shot](/uploads/abc/shot.png)",
    url: "/uploads/abc/shot.png",
  };
  const { run, sent } = gitlab(ok(uploaded));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
  const result = await run(
    call(createUpload, {
      base64: png,
      content_type: "image/png",
      filename: "shot.png",
      project: "team/engine",
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.markdown, uploaded.markdown);
  assert.equal(sent[0]?.path, "/api/v4/projects/team%2Fengine/uploads");
  const boundary =
    /boundary=(?<boundary>.+)$/u.exec(sent[0]?.content_type ?? "")?.groups
      ?.boundary ?? "";
  assert.match(
    sent[0]?.content_type ?? "",
    /^multipart\/form-data; boundary=/u
  );
  const body = Buffer.from(sent[0]?.body_base64 ?? "", "base64");
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="shot.png"\r\nContent-Type: image/png\r\n\r\n`;
  assert.ok(body.subarray(0, head.length).equals(Buffer.from(head)));
  assert.ok(
    body
      .subarray(head.length, head.length + 4)
      .equals(Buffer.from(png, "base64"))
  );
  assert.ok(body.toString("latin1").endsWith(`\r\n--${boundary}--\r\n`));
});

await test("a commit without a clone sends GitLab's actions", async () => {
  const commit = { author_name: "Ada", id: "c2", short_id: "c2", title: "Fix" };
  const { run, sent } = gitlab(ok(commit));
  const result = await run(
    call(commitFiles, {
      actions: [
        { action: "update", content: "x", file_path: "a.txt" },
        { action: "move", file_path: "b/c.txt", previous_path: "c.txt" },
        { action: "create", base64: true, content: "AAE=", file_path: "d.bin" },
      ],
      branch: "fix",
      message: "Fix",
      project: "42",
      start_branch: "main",
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(sent[0]?.body, {
    actions: [
      { action: "update", content: "x", file_path: "a.txt" },
      { action: "move", file_path: "b/c.txt", previous_path: "c.txt" },
      {
        action: "create",
        content: "AAE=",
        encoding: "base64",
        file_path: "d.bin",
      },
    ],
    branch: "fix",
    commit_message: "Fix",
    start_branch: "main",
  });
});

await test("an answer larger than connect hands on names the setting that lets it through", async () => {
  const { run } = gitlab(tooLarge);
  const log = await run(call(jobLog, { job_id: 5001, project: "42" }));
  assert.ok(log._tag === "Failure" && log.failure instanceof NotOffered);
  assert.match(log.failure.route, /most_answer_megabytes/u);
  const zip = await run(
    call(downloadArtifacts, { job_id: 5001, project: "42" })
  );
  assert.ok(zip._tag === "Failure" && zip.failure instanceof NotOffered);
});

await test("the to-do list is the pending one unless asked", async () => {
  const todo = {
    action_name: "review_requested",
    author: user,
    created_at: "2026-12-08T10:00:00.000Z",
    id: 9,
    project: { path_with_namespace: "team/engine" },
    state: "pending",
    target_type: "MergeRequest",
    target_url: "https://gitlab.example.com/team/engine/-/merge_requests/12",
  };
  const { run, sent } = gitlab(ok([todo]));
  const result = await run(call(listTodos, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.todos[0]?.action_name, "review_requested");
  assert.equal(sent[0]?.query?.state, "pending");
});

await test("variables come back without values, and a new key is created after a 404", async () => {
  const variable = {
    environment_scope: "*",
    key: "DEPLOY_TOKEN",
    masked: true,
    protected: true,
    value: "s3cr3t",
    variable_type: "env_var",
  };
  const listed = gitlab(ok([variable]));
  const result = await listed.run(call(listVariables, { project: "42" }));
  assert.ok(result._tag === "Success");
  assert.ok(!JSON.stringify(result.success).includes("s3cr3t"));
  const plain = { ...variable, key: "RELEASE", masked: false, value: "1.2" };
  const setting = gitlab((request) =>
    request.method === "GET"
      ? { body: { message: "404 Variable Not Found" }, status: 404 }
      : ok(plain)
  );
  const set = await setting.run(
    call(setVariable, { key: "RELEASE", project: "42", value: "1.2" })
  );
  assert.ok(set._tag === "Success");
  assert.deepEqual(
    setting.sent.map(({ method, path }) => [method, path]),
    [
      ["GET", "/api/v4/projects/42/variables/RELEASE"],
      ["POST", "/api/v4/projects/42/variables"],
    ]
  );
  assert.equal(setting.sent[0]?.query?.["filter[environment_scope]"], "*");
  assert.deepEqual(setting.sent[1]?.body, {
    environment_scope: "*",
    key: "RELEASE",
    value: "1.2",
  });
  // An existing masked or hidden variable is a secret: not overwritten, not unmasked.
  const guarded = gitlab((request) =>
    request.method === "GET" ? ok(variable) : ok(plain)
  );
  const refused = await guarded.run(
    call(setVariable, {
      key: "DEPLOY_TOKEN",
      masked: false,
      project: "42",
      value: "x",
    })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NotOffered
  );
  assert.deepEqual(
    guarded.sent.map(({ method }) => method),
    ["GET"]
  );
});

await test("what needs a secret or a route refuses with NotOffered before anything is sent", async () => {
  const { run, sent } = gitlab(ok({}));
  const results = [
    await run(
      call(setVariable, {
        key: "TOKEN",
        masked: true,
        project: "42",
        value: "x",
      })
    ),
    await run(
      call(createToken, {
        expires_at: "2027-01-01",
        name: "ci",
        project: "42",
        scopes: ["read_api"],
        secret: "secret://CI_READ_TOKEN",
      })
    ),
    await run(call(watchProject, { project: "42" })),
    await run(
      call(jobTerminal, { command: "ls", job_id: 5001, project: "42" })
    ),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.ok(result.failure.route.length > 0);
  }
  assert.equal(sent.length, 0);
});

await test("the account's password, two-factor sign-in and signing in always refuse with NotPossible", async () => {
  const { run, sent } = gitlab(ok({}));
  const results = [
    await run(call(changePassword, {})),
    await run(call(twoFactor, { action: "recovery-codes" })),
    await run(call(signIn, { provider: "saml" })),
  ];
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotPossible
    );
    assert.match(result.failure.reason, /only the person may do/u);
  }
  assert.equal(sent.length, 0);
});
