// GitLab reads refs/heads/main as main, so a change takes a branch by its one plain name: what is
// compared with another branch, and what the person reads, is then what GitLab does.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { matched, writeLine, wrongWrite } from "../src/api-writes.ts";
import * as contracts from "../src/contracts.ts";
import { lineOf } from "./change.ts";

const project = "team/engine";
const onMr = { iid: 12, project, title_now: "Fix" };
const commit = {
  actions: [{ action: "delete", file_path: "a.ts" }],
  message: "Drop a",
  project,
};
const opened = { project, source_branch: "fix", title: "Fix" };
const onJob = { job_id: 5, name: "test", project };
const merge = { ...onMr, checks: "none", remove_source_branch: true };

/** Every place a change takes a branch in, as the call with that branch in it. */
const TAKES: readonly (readonly [
  string,
  { readonly input: Schema.Top },
  (branch: string) => object,
])[] = [
  ["branch", contracts.commitFilesAny, (branch) => ({ ...commit, branch })],
  [
    "start_branch",
    contracts.commitFilesAny,
    (start_branch) => ({ ...commit, branch: "fix", start_branch }),
  ],
  [
    "name",
    contracts.createBranchAny,
    (name) => ({ name, project, ref: "develop" }),
  ],
  ["ref", contracts.createBranchAny, (ref) => ({ name: "fix", project, ref })],
  ["name", contracts.deleteBranch, (name) => ({ name, project })],
  [
    "source_branch",
    contracts.createMrAny,
    (source_branch) => ({ ...opened, source_branch }),
  ],
  [
    "target_branch",
    contracts.createMrAny,
    (target_branch) => ({ ...opened, target_branch }),
  ],
  [
    "target_branch",
    contracts.editMrAny,
    (target_branch) => ({ ...onMr, target_branch }),
  ],
  [
    "name",
    contracts.protectBranch,
    (name) => ({
      allow_force_push: false,
      covers_default: false,
      merge: "nobody",
      name,
      other_rules: [],
      project,
      push: "nobody",
    }),
  ],
  ["into", contracts.mergeMrAny, (into) => ({ ...merge, into })],
  ["ref", contracts.runPipeline, (ref) => ({ project, ref })],
  ["ref", contracts.retryPipeline, (ref) => ({ pipeline_id: 9, project, ref })],
  [
    "ref",
    contracts.cancelPipeline,
    (ref) => ({ pipeline_id: 9, project, ref }),
  ],
  ["ref", contracts.retryJob, (ref) => ({ ...onJob, ref })],
  ["ref", contracts.cancelJob, (ref) => ({ ...onJob, ref })],
  ["ref", contracts.playJob, (ref) => ({ ...onJob, ref })],
];

for (const [index, [field, { input }, withBranch]] of TAKES.entries()) {
  test(`${index + 1}. ${field} of a change takes main, and refuses refs/heads/main`, () => {
    const takes = Schema.is(input);
    assert.ok(takes(withBranch("main")));
    assert.ok(!takes(withBranch("refs/heads/main")));
  });
}

for (const [branch, start_branch] of [
  ["refs/heads/main", "main"],
  ["main", "refs/heads/main"],
  ["refs/heads/main", "refs/heads/main"],
  ["main", "main"],
] as const) {
  test(`a commit to ${branch} that starts from ${start_branch} is refused`, () => {
    const takes = Schema.is(contracts.commitFilesAny.input);
    assert.ok(!takes({ ...commit, branch, start_branch }));
  });
}

test("a refused branch says which name to give", async () => {
  await assert.rejects(
    lineOf(contracts.describeRunPipeline, { project, ref: "refs/heads/main" }),
    /give the branch's plain name: main, not refs\/heads\/main/u
  );
});

const toApi = (path: string, body: Readonly<Record<string, string>>) => ({
  body,
  method: "POST" as const,
  path: `/api/v4/projects/team%2Fengine/${path}`,
});

test("a tag or a release made through gitlab::api starts from a plain name", () => {
  const tag = { ref: "main", tag_name: "v1" };
  for (const path of ["repository/tags", "releases"]) {
    assert.equal(wrongWrite(toApi(path, tag)), undefined);
    assert.match(
      wrongWrite(toApi(path, { ...tag, ref: "refs/heads/main" })) ?? "",
      /^its field ref takes a branch's plain name/u
    );
  }
});

/** The line of a schedule on `ref`, which may run. */
const lineFor = (ref: string) => {
  const write = toApi("pipeline_schedules", {
    cron: "0 1 * * *",
    description: "Nightly",
    ref,
  });
  assert.ok(matched(write));
  assert.equal(wrongWrite(write), undefined);
  return writeLine(write);
};

test("a schedule takes a full ref, and its line says the branch's plain name", () => {
  assert.equal(lineFor("refs/heads/main"), lineFor("main"));
  assert.match(lineFor("refs/heads/main"), /ref "main"/u);
  assert.match(lineFor("refs/tags/main"), /ref "refs\/tags\/main"/u);
});

test("a merge request opened without a description, or with an empty one, gets no template", async () => {
  // GitLab fills a template in on its own page only, never through the API.
  const [without, empty] = await Promise.all([
    lineOf(contracts.describeCreateMrAny, opened),
    lineOf(contracts.describeCreateMrAny, { ...opened, description: "" }),
  ]);
  assert.doesNotMatch(without, /template|description/u);
  assert.equal(empty.replace(', description ""', ""), without);
});
