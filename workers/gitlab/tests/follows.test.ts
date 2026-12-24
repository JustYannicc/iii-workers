// What GitLab's own pages say follows a change, which a line then says too: src/follows.ts has the page
// beside each.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  describeApi,
  describeCommitFiles,
  describeCreateIssue,
  describeCreateMr,
  describeDeleteVariable,
  describeEditIssue,
  describeEditMr,
  describeRunPipeline,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";

const project = "team/engine";
const onIssue = { iid: 3, project, title_now: "Broken" };
const onMr = { iid: 12, project, title_now: "Fix" };
const issue = { description: "x", project, title: "Broken" };
const opened = { project, source_branch: "fix-it", title: "Fix" };

test("a scoped label says that any other of its beginning comes off", async () => {
  const [one, two, plain] = await Promise.all([
    lineOf(describeEditIssue, { ...onIssue, add_labels: ["workflow::done"] }),
    lineOf(describeEditMr, {
      ...onMr,
      add_labels: ["a::b::c", "a::b::d", "team::x"],
    }),
    lineOf(describeEditIssue, { ...onIssue, add_labels: ["bug"] }),
  ]);
  assert.match(one, /\. May take off other "workflow::" labels\. /u);
  assert.match(two, /\. May take off other "a::b::", "team::" labels\. /u);
  assert.doesNotMatch(plain, /take off/iu);
});

test("two labels of one scope in one call say that a paid plan keeps one", async () => {
  const [two, one] = await Promise.all([
    lineOf(describeCreateIssue, {
      ...issue,
      labels: ["workflow::a", "workflow::b", "team::x"],
    }),
    lineOf(describeCreateIssue, {
      ...issue,
      labels: ["workflow::a", "workflow::a", "team::x"],
    }),
  ]);
  assert.match(two, /\. A paid plan keeps only one "workflow::" label\. /u);
  assert.doesNotMatch(one, /paid plan/u);
});

test("several assignees or reviewers say that GitLab Free keeps the first", async () => {
  const several = ["ada", "grace.hopper"];
  const [made, changed, asked, one] = await Promise.all([
    lineOf(describeCreateIssue, { ...issue, assignees: several }),
    lineOf(describeEditIssue, { ...onIssue, assignees: several }),
    lineOf(describeEditMr, { ...onMr, reviewers: several }),
    lineOf(describeEditMr, { ...onMr, assignees: ["ada"], reviewers: ["ada"] }),
  ]);
  for (const line of [made, changed, asked]) {
    assert.match(
      line,
      /GitLab Free keeps only the first of several people\. /u
    );
  }
  assert.doesNotMatch(one, /Free/u);
});

test("a due date that has passed says nothing of a mail", async () => {
  assert.doesNotMatch(
    await lineOf(describeCreateIssue, { ...issue, due_date: "2020-01-01" }),
    /mails/iu
  );
});

test("a scoped label, an assignee and a due date fit with a long project", async () => {
  const line = await lineOf(describeEditIssue, {
    ...onIssue,
    add_labels: ["workflow::in review"],
    assignees: ["grace.hopper"],
    due_date: "2099-01-31",
    project: "a-company/team-platform/engine-services",
    title_now: "Make the engine start faster than it did",
  });
  assert.doesNotMatch(line, /^This will be refused/u);
  assert.match(line, /may take off other "workflow::" labels/iu);
});

test("putting a label on something tells who follows the label", async () => {
  const [created, edited, taken] = await Promise.all([
    lineOf(describeCreateIssue, { ...issue, labels: ["bug"] }),
    lineOf(describeEditIssue, { ...onIssue, add_labels: ["bug"] }),
    lineOf(describeEditIssue, { ...onIssue, remove_labels: ["bug"] }),
  ]);
  assert.match(created, /Tells watchers, the labels' followers\. /u);
  assert.match(edited, /Tells followers, the labels' followers\. /u);
  assert.match(taken, /Tells followers\. /u);
});

test("whoever is assigned or asked is told, and who had it before", async () => {
  const [made, changed, nobody, asked] = await Promise.all([
    lineOf(describeCreateIssue, { ...issue, assignees: ["ada"] }),
    lineOf(describeEditIssue, { ...onIssue, assignees: ["ada"] }),
    lineOf(describeEditIssue, { ...onIssue, assignees: [] }),
    lineOf(describeEditMr, {
      ...onMr,
      assignees: ["ada"],
      reviewers: ["ada", "grace.hopper"],
    }),
  ]);
  assert.match(made, /Tells @ada, watchers\. /u);
  assert.match(changed, /Tells @ada, whoever had it before, followers\. /u);
  assert.match(nobody, /Tells whoever had it before, followers\. /u);
  assert.match(
    asked,
    /Tells @ada, @grace\.hopper, whoever had it before, followers\. /u
  );
});

test("somebody assigned to a confidential issue can read it", async () => {
  const [hidden, open, unknown] = await Promise.all([
    lineOf(describeCreateIssue, {
      ...issue,
      assignees: ["ada"],
      confidential: true,
    }),
    lineOf(describeCreateIssue, { ...issue, assignees: ["ada"] }),
    lineOf(describeEditIssue, { ...onIssue, assignees: ["ada"] }),
  ]);
  assert.match(hidden, /Who is assigned can read it, member or not\. /u);
  assert.doesNotMatch(open, /can read it/u);
  assert.match(unknown, /If confidential, who is assigned can read it, /u);
});

test("a due date says that people are mailed the day before", async () => {
  const due_date = "2099-01-31";
  const [made, changed, none, closed] = await Promise.all([
    lineOf(describeCreateIssue, { ...issue, due_date }),
    lineOf(describeEditIssue, { ...onIssue, due_date }),
    lineOf(describeEditIssue, { ...onIssue, due_date: null }),
    lineOf(describeEditIssue, { ...onIssue, due_date, state: "close" }),
  ]);
  for (const line of [made, changed]) {
    assert.match(line, /mails who takes part the day before it is due\. /u);
  }
  for (const line of [none, closed]) {
    assert.doesNotMatch(line, /day before/u);
  }
});

test("a title that ends or begins a draft says so, and a draft is never said to merge", async () => {
  const draft = { ...onMr, title_now: "Draft: Fix" };
  const [ready, drafted, still, worded] = await Promise.all([
    lineOf(describeEditMr, { ...draft, title: "Fix" }),
    lineOf(describeEditMr, { ...onMr, title: "[Draft] Fix" }),
    lineOf(describeEditMr, { ...draft, title: "draft: Fix it" }),
    lineOf(describeEditMr, { ...draft, description: "Better words" }),
  ]);
  assert.match(ready, /No longer a draft, so it can merge\. /u);
  assert.match(ready, /it then merges by itself/u);
  assert.match(drafted, /A draft then, which cannot merge\. /u);
  for (const line of [drafted, still, worded]) {
    assert.doesNotMatch(line, /merges by itself|No longer/u);
  }
});

test("a merge request opened ready and without a reviewer may ask Code Owners", async () => {
  const [ready, draft, asked] = await Promise.all([
    lineOf(describeCreateMr, opened),
    lineOf(describeCreateMr, { ...opened, title: "Draft: Fix" }),
    lineOf(describeCreateMr, { ...opened, reviewers: ["ada"] }),
  ]);
  assert.match(ready, /May ask Code Owners for a review\. /u);
  assert.doesNotMatch(draft, /Code Owners/u);
  assert.doesNotMatch(asked, /Code Owners/u);
});

const commit = {
  actions: [{ action: "delete" as const, file_path: "src/a.ts" }],
  branch: "main",
  project,
};
for (const [message, makes] of [
  ["Draft: try it", true],
  ["fixup! Fix", true],
  ["Fix the draft", false],
  ["Fix\n\nDraft: no first line", false],
] as const) {
  test(`a commit called ${JSON.stringify(message)} ${makes ? "makes" : "leaves"} its merge requests ${makes ? "drafts" : "as they are"}`, async () => {
    const line = await lineOf(describeCommitFiles, { ...commit, message });
    assert.equal(/makes its MRs drafts/iu.test(line), makes);
  });
}

test("a commit to a new branch makes nothing a draft", async () => {
  assert.doesNotMatch(
    await lineOf(describeCommitFiles, {
      ...commit,
      branch: "new-one",
      message: "Draft: try it",
      start_branch: "main",
    }),
    /drafts/iu
  );
});

test("a new pipeline says that it may stop older ones", async () => {
  assert.match(
    await lineOf(describeRunPipeline, { project, ref: "main" }),
    /use paid CI, stop older pipelines\. /u
  );
});

test("a deleted variable or package says what may take its place", async () => {
  assert.match(
    await lineOf(describeDeleteVariable, { key: "RELEASE", project }),
    /do without it, or take another of that name\. /u
  );
  assert.match(
    await lineOf(describeApi, {
      method: "DELETE",
      now: { package: "engine 1.2.0" },
      path: "/api/v4/projects/team%2Fengine/packages/7",
    }),
    /no longer finds it, or gets a public one of that name\. /u
  );
});
