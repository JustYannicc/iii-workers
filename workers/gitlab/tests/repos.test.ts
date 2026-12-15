// Projects and repositories: what is asked of connect, and what comes back.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  listRepos,
  ProjectId,
  readFile,
  ServiceRefused,
  viewRepo,
} from "../src/contracts.ts";
import { gitlab, ok, project } from "./fixtures.ts";

test("connect would take the description: one GitLab address per account", async () => {
  // withConnect refuses a description connect would refuse, and sends each request to the
  // account's own site. Two accounts on two instances each read their own project.
  await Promise.all(
    ["gitlab.com", "git.example.org"].map(async (site) => {
      const { run, sent } = gitlab(ok(project), { site });
      const result = await run(
        call(viewRepo, { account: "work", project: "team/engine" })
      );
      assert.ok(result._tag === "Success", site);
      assert.equal(sent[0]?.path, "/api/v4/projects/team%2Fengine");
    })
  );
});

test("a project is named by its full path or its id, and never climbs out of its path", () => {
  const valid = Schema.is(ProjectId);
  for (const good of ["42", "team/engine", "a/b/c.d", "x_y/z-1"]) {
    assert.ok(valid(good), good);
  }
  for (const bad of [
    "",
    "engine",
    "team/..",
    "../x",
    "team/./x",
    "a b/c",
    "a/b?x",
    "a%2Fb",
  ]) {
    assert.ok(!valid(bad), bad);
  }
});

test("a project's runner token never reaches the caller, even through gitlab::api::get", async () => {
  const { run } = gitlab(ok(project));
  const result = await run(call(apiGet, { path: "/api/v4/projects/42" }));
  assert.ok(result._tag === "Success");
  const text = JSON.stringify(result.success.body);
  assert.ok(text.includes("runners_token"));
  assert.ok(!text.includes("GR1348941"));
});

test("listing projects asks for the account's own, newest activity first, a page of the setting's size", async () => {
  const { run, sent } = gitlab(ok([project]));
  const result = await run(call(listRepos, { search: "eng" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.projects[0]?.path_with_namespace, "team/engine");
  assert.deepEqual(sent[0]?.query, {
    membership: "true",
    order_by: "last_activity_at",
    per_page: "20",
    search: "eng",
  });
  const inGroup = gitlab(ok([]));
  await inGroup.run(call(listRepos, { group: "team/sub", per_page: 5 }));
  assert.equal(inGroup.sent[0]?.path, "/api/v4/groups/team%2Fsub/projects");
  assert.equal(inGroup.sent[0]?.query?.include_subgroups, "true");
});

test("reading a file without a ref reads it on the default branch, as text", async () => {
  const { run, sent } = gitlab((request) =>
    request.path.includes("/files/")
      ? ok({
          blob_id: "b1",
          content: Buffer.from('{"token": "kept", "value": 1}\n').toString(
            "base64"
          ),
          encoding: "base64",
          file_path: "config/a.json",
          last_commit_id: "c1",
          ref: "main",
          size: 30,
        })
      : ok(project)
  );
  const result = await run(
    call(readFile, { path: "config/a.json", project: "team/engine" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    sent.map(({ path, query }) => [path, query]),
    [
      ["/api/v4/projects/team%2Fengine", undefined],
      [
        "/api/v4/projects/team%2Fengine/repository/files/config%2Fa.json",
        { ref: "main" },
      ],
    ]
  );
  // The file as it is in the repository: fields connect withholds in GitLab's own answers are
  // untouched inside a file's content.
  assert.equal(result.success.encoding, "text");
  assert.equal(result.success.content, '{"token": "kept", "value": 1}\n');
});

test("a file that is not text comes back as base64", async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]).toString(
    "base64"
  );
  const { run } = gitlab(
    ok({
      blob_id: "b1",
      content: bytes,
      encoding: "base64",
      file_path: "logo.png",
      last_commit_id: "c1",
      ref: "dev",
      size: 6,
    })
  );
  const result = await run(
    call(readFile, { path: "logo.png", project: "42", ref: "dev" })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    [result.success.encoding, result.success.content],
    ["base64", bytes]
  );
});

test("a refusal reaches the caller with its status, not GitLab's words", async () => {
  const { run } = gitlab({
    body: { message: "404 Project Not Found" },
    status: 404,
  });
  const result = await run(call(viewRepo, { project: "team/gone" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  // Its status in connect's words, never "Project Not Found" as the service said it.
  assert.deepEqual(refusedWith(result.failure), {
    code: "other",
    status: 404,
  });
  assert.ok(!result.failure.message.includes("Project Not Found"));
});
