// Files in and out, to-dos, variables, and the functions that refuse with their route.
import assert from "node:assert/strict";

import { AnswerTooLarge } from "connect/service";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  changePassword,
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
import {
  fromSession,
  gate,
  gitlab,
  ok,
  project,
  SESSION,
  uploaded,
  user,
  variable,
} from "./fixtures.ts";

const tooLarge = new AnswerTooLarge({
  bytes: 20_000_000,
  most: 10_485_760,
  service: "gitlab",
});

test("an attachment goes up as one multipart form with the file as its file part", async () => {
  const { run, sent } = gitlab((request) =>
    ok(request.method === "GET" ? project : uploaded)
  );
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64");
  const input = {
    can_open: "whoever_sees_the_project",
    base64: png,
    content_type: "image/png",
    filename: "shot.png",
    project: "team/engine",
  } as const;
  gate.allow(createUpload, input, SESSION);
  const result = await run(call(createUpload, input, fromSession));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.markdown, uploaded.markdown);
  assert.equal(sent[1]?.path, "/api/v4/projects/team%2Fengine/uploads");
  const boundary =
    /boundary=(?<boundary>.+)$/u.exec(sent[1]?.content_type ?? "")?.groups
      ?.boundary ?? "";
  assert.match(
    sent[1]?.content_type ?? "",
    /^multipart\/form-data; boundary=/u
  );
  const body = Buffer.from(sent[1]?.body_base64 ?? "", "base64");
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="shot.png"\r\nContent-Type: image/png\r\n\r\n`;
  assert.ok(body.subarray(0, head.length).equals(Buffer.from(head)));
  assert.ok(
    body
      .subarray(head.length, head.length + 4)
      .equals(Buffer.from(png, "base64"))
  );
  assert.ok(body.toString("latin1").endsWith(`\r\n--${boundary}--\r\n`));
});

test("an answer larger than connect hands on names the setting that lets it through", async () => {
  const { run } = gitlab(tooLarge);
  const log = await run(call(jobLog, { job_id: 5001, project: "42" }));
  assert.ok(log._tag === "Failure" && log.failure instanceof NotOffered);
  assert.match(log.failure.route, /most_answer_megabytes/u);
  const zip = await run(
    call(downloadArtifacts, { job_id: 5001, project: "42" })
  );
  assert.ok(zip._tag === "Failure" && zip.failure instanceof NotOffered);
});

test("the to-do list is the pending one unless asked", async () => {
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

test("variables come back without values", async () => {
  const secret = {
    ...variable,
    key: "DEPLOY_TOKEN",
    masked: true,
    value: "s3cr3t",
  };
  const listed = gitlab(ok([secret]));
  const result = await listed.run(call(listVariables, { project: "42" }));
  assert.ok(result._tag === "Success");
  assert.ok(!JSON.stringify(result.success).includes("s3cr3t"));
});

test("a masked or hidden variable is a secret: not overwritten, not unmasked", async () => {
  const input = {
    key: "DEPLOY_TOKEN",
    masked: false,
    project: "team/engine",
    replaces: true,
    value: "x",
  };
  for (const secret of [{ masked: true }, { hidden: true, masked: false }]) {
    const { run, sent } = gitlab(ok({ ...variable, ...secret }));
    gate.allow(setVariable, input, SESSION);
    // oxlint-disable-next-line no-await-in-loop -- the gate is one, its receipts are spent in turn
    const refused = await run(call(setVariable, input, fromSession));
    assert.ok(
      refused._tag === "Failure" && refused.failure instanceof NotOffered
    );
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  }
});

test("what needs a secret or a route refuses with NotOffered before anything is sent", async () => {
  const { run, sent } = gitlab(ok({}));
  const results = [
    await run(
      call(setVariable, {
        key: "TOKEN",
        masked: true,
        project: "team/engine",
        replaces: false,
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

test("the account's password, two-factor sign-in and signing in always refuse with NotPossible", async () => {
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
