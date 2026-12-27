// What a build left behind can hold a secret (a .env among its artifacts), so a deployment may keep it
// from agents: it comes only through the functions of its own, and no other hands it out. An export, the
// whole of a project, has one too. What a held report has is read no other way either.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  apiGet,
  downloadExport,
  downloadFile,
  latestArtifacts,
  NotOffered,
} from "../src/contracts.ts";
import { gitlab, ok } from "./fixtures.ts";

const project = "team/engine";
const OWN = /gitlab::job::latest-artifacts/u;
const EXPORT = /gitlab::export::download/u;
const DOTENV = "API_KEY=made-up\n";

test("the download function no longer has a job's artifacts or an export, and says where they are", async () => {
  const before = { job: "build", kind: "job_artifacts", project, ref: "main" };
  const exported = { kind: "export", project };
  for (const [given, where] of [
    [before, OWN],
    [{ ...before, path: "dist/.env" }, OWN],
    [{ ...before, account: "work" }, OWN],
    [exported, EXPORT],
    [{ group: "team/tools", kind: "export" }, EXPORT],
    // Whatever else is wrong with it.
    [{ kind: "job_artifacts" }, OWN],
    [{ ...before, job_id: 7, ref: "/main" }, OWN],
    [{ kind: "export" }, EXPORT],
    [{ ...exported, group: "team" }, EXPORT],
  ] as const) {
    const { run, sent } = gitlab(ok(DOTENV));
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const result = await run(
      call(downloadFile, Schema.decodeUnknownSync(downloadFile.input)(given))
    );
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      String(result)
    );
    assert.match(result.failure.route, where);
    assert.deepEqual(sent, []);
  }
});

test("an export is of a project or of a group, one of them", async () => {
  const takes = Schema.decodeUnknownOption(downloadExport.input);
  assert.equal(takes({ group: "team/tools" })._tag, "Some");
  for (const wrong of [
    {},
    { group: "team", project },
    { path: "a", project },
    { project: "../x" },
  ]) {
    assert.equal(takes(wrong)._tag, "None", JSON.stringify(wrong));
  }
  const { run, sent } = gitlab({
    body: Buffer.from([0x1f, 0x8b, 0x08, 0xff]).toString("base64"),
    content_type: "application/gzip",
    status: 200,
  });
  const got = await run(call(downloadExport, { group: "team/tools" }));
  assert.ok(got._tag === "Success", String(got));
  assert.equal(got.success.encoding, "base64");
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/groups/team%2Ftools/export/download",
  ]);
});

test("the latest artifacts of a branch come by the job's name, whole or one file", async () => {
  const { run, sent } = gitlab({
    body: Buffer.from(DOTENV).toString("base64"),
    content_type: "text/plain",
    status: 200,
  });
  const asked = { job: "build", project, ref: "main" };
  const one = await run(call(latestArtifacts, { ...asked, path: "a/b.txt" }));
  assert.ok(one._tag === "Success", String(one));
  assert.deepEqual(one.success, {
    content: DOTENV,
    content_type: "text/plain",
    encoding: "text",
  });
  await run(call(latestArtifacts, asked));
  assert.deepEqual(sent.map(wentTo), [
    "GET /api/v4/projects/team%2Fengine/jobs/artifacts/main/raw/a/b.txt?job=build",
    "GET /api/v4/projects/team%2Fengine/jobs/artifacts/main/download?job=build",
  ]);
});

test("a branch or a path that leads out of the artifacts is refused", () => {
  const takes = Schema.decodeUnknownOption(latestArtifacts.input);
  const asked = { job: "a", project, ref: "main" };
  assert.equal(takes(asked)._tag, "Some");
  for (const wrong of [
    { ref: "/main" },
    { ref: "%2e%2e" },
    { ref: "../x" },
    { path: "../../secure_files/5/download" },
    { path: "/a" },
    { job: "" },
  ]) {
    assert.equal(
      takes({ ...asked, ...wrong })._tag,
      "None",
      JSON.stringify(wrong)
    );
  }
});

const JOBS = "/api/v4/projects/team%2Fengine/jobs";
/** Every way GitLab's API has to one file of a build, or to their list, and other spellings of them. */
const BUILD_FILES = [
  `${JOBS}/7/artifacts/.env`,
  `${JOBS}/7/artifacts/dist/.env`,
  `${JOBS}/7/artifacts/tree`,
  `${JOBS}/7/artifacts.json/.env`,
  `${JOBS}/7/artifacts%2F.env`,
  `${JOBS}%2F7%2Fartifacts%2F.env`,
  `${JOBS}/artifacts/main/raw/.env`,
  `${JOBS}/artifacts/main/download`,
  `${JOBS}/artifacts/fix%2Fa/raw/dist/.env`,
];

test("gitlab::api::get reads no file a build left behind, not where GitLab sends it on either", async () => {
  for (const path of BUILD_FILES) {
    const { run, sent } = gitlab({ ...ok(DOTENV), content_type: "text/plain" });
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const result = await run(call(apiGet, { path }));
    assert.equal(result._tag, "Failure", path);
    assert.match(JSON.stringify(result), OWN);
    assert.deepEqual(sent, []);
    const moved = gitlab({
      body: null,
      headers: { location: path },
      status: 302,
    });
    // oxlint-disable-next-line no-await-in-loop -- as above
    const led = await moved.run(call(apiGet, { path: "/api/v4/version" }));
    assert.ok(led._tag === "Failure" && led.failure instanceof NotOffered);
    assert.equal(moved.sent.length, 1, path);
  }
});

test("nor all of them as one zip, though every byte of it came through as text", async () => {
  for (const zip of [`PK\u0003\u0004\n\0${DOTENV}`, "PK\u0005\u0006\0"]) {
    for (const content_type of ["application/zip", "text/plain"]) {
      const { run } = gitlab({ ...ok(zip), content_type });
      // oxlint-disable-next-line no-await-in-loop -- one world at a time
      const result = await run(call(apiGet, { path: `${JOBS}/7/artifacts` }));
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered
      );
      assert.match(result.failure.route, /gitlab::job::artifacts/u);
    }
  }
});

test("a job itself, its log and a file of the repository called like one are read as before", async () => {
  for (const path of [
    `${JOBS}/7`,
    `${JOBS}/7/trace`,
    "/api/v4/projects/42/repository/files/jobs%2F7%2Fartifacts%2F.env",
    "/api/v4/projects/42/repository/branches/jobs%2Fartifacts%2Fx",
    "/api/v4/projects/42/wikis/artifacts",
  ]) {
    const { run, sent } = gitlab(ok({ id: 7 }));
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const result = await run(call(apiGet, { path }));
    assert.equal(result._tag, "Success", path);
    assert.equal(sent.length, 1);
  }
});

const PIPELINE = "/api/v4/projects/team%2Fengine/pipelines/46";
/** What the tests printed and what a scan found, read any other way than as a job's report. */
const HELD_READS = [
  [`${PIPELINE}/test_report`, /gitlab::job::log/u],
  [`${PIPELINE}/test_report.json`, /gitlab::job::log/u],
  [`${PIPELINE}%2Ftest_report`, /gitlab::job::log/u],
  ["/api/v4/projects/42/vulnerability_findings", /in GitLab/u],
  ["/api/v4/projects/42/vulnerability_findings.json", /in GitLab/u],
  ["/api/v4/projects/team%2Fengine/vulnerabilities", /in GitLab/u],
  ["/api/v4/vulnerabilities/5", /in GitLab/u],
  ["/api/v4/vulnerabilities/5.json", /in GitLab/u],
  ["/api/v4/security/vulnerability_exports/2/download", /in GitLab/u],
  ["/api/v4/security/vulnerability_archive_exports/2/download", /in GitLab/u],
] as const;

test("what a held report has is not read from GitLab's own reading of it either", async () => {
  for (const [path, route] of HELD_READS) {
    const direct = gitlab(ok([{ raw_metadata: DOTENV }]));
    const moved = gitlab(({ path: asked }) =>
      asked === path
        ? ok([{ raw_metadata: DOTENV }])
        : { body: null, headers: { location: path }, status: 302 }
    );
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const results = await Promise.all([
      direct.run(call(apiGet, { path })),
      moved.run(call(apiGet, { path: "/api/v4/version" })),
    ]);
    for (const result of results) {
      assert.ok(
        result._tag === "Failure" && result.failure instanceof NotOffered,
        path
      );
      assert.match(result.failure.route, route);
    }
    assert.deepEqual([direct.sent.length, moved.sent.length], [0, 1], path);
  }
});

test("the counts of a pipeline's tests, linked issues, packages and an export's state are read", async () => {
  for (const path of [
    `${PIPELINE}/test_report_summary`,
    "/api/v4/vulnerabilities/5/issue_links",
    "/api/v4/projects/42/dependencies",
    "/api/v4/dependency_list_exports/3/download",
    "/api/v4/security/vulnerability_exports/2",
    "/api/v4/projects/42/repository/files/vulnerabilities%2Ftest_report/raw",
    "/api/v4/projects/42/wikis/vulnerabilities",
  ]) {
    const { run, sent } = gitlab(ok({ total: { count: 3 } }));
    // oxlint-disable-next-line no-await-in-loop -- one world at a time
    const result = await run(call(apiGet, { path }));
    assert.equal(result._tag, "Success", path);
    assert.equal(sent.length, 1);
  }
});
