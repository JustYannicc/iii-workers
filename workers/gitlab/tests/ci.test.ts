// Pipelines, jobs and their logs, and search.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  jobArtifact,
  jobLog,
  listPipelines,
  searchCode,
  viewPipeline,
  viewRelease,
  viewJob,
} from "../src/contracts.ts";
import { logLines } from "../src/requests.ts";
import { gitlab, job, ok, pipeline } from "./fixtures.ts";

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
