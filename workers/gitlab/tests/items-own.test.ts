// In the person's own project the plain functions run without asking, each only where its conditions hold.
// What a page is offered as pressable is pressed here, at the GitLab it was read from: none may refuse.
import assert from "node:assert/strict";

import { test } from "vitest";

import type { Action } from "../src/contracts/items-read.ts";
import { issue, ok, user } from "./fixtures.ts";
import {
  detail,
  ISSUE,
  issueAs,
  litIn,
  press,
  pressAll,
  readAs,
  theirs,
  thread,
} from "./items-theirs.ts";
import type { Fields } from "./items-world.ts";
import { HEAD, mine, NAMED, P, refusal, somebody, there } from "./own-world.ts";
import type { Answers } from "./own-world.ts";

test("where nothing can start, all but closing it is lit, and every one of them runs", async () => {
  const gitlab = theirs(detail());
  const { all } = await readAs(gitlab);
  assert.deepEqual(litIn(all), [
    "comment",
    "review",
    "approve",
    "merge",
    "draft",
    "edit",
    "edit",
    "labels",
    "assignees",
    "reviewers",
    "milestone",
    // Of its thread, and of the comment that began it.
    "comment",
    "resolve",
    "edit",
  ]);
  const taken = all.find(({ action }) => action === "delete");
  assert.deepEqual(
    [taken?.function_id, taken?.blocked?.name, taken?.asks],
    ["gitlab::comment::delete", "needs_approval", true]
  );
  const merge = all.find(({ action }) => action === "merge");
  assert.equal(merge?.function_id, "gitlab::mr::merge");
  // The plain function deletes no branch, so nobody is asked about it.
  assert.equal(merge?.input.remove_source_branch, false);
  assert.equal(merge?.needs, undefined);
  assert.equal(merge?.also, undefined);
  await pressAll(gitlab, all);
});

const withCi = ok({ ...mine, ci_config_path: "ci/all.yml" });
const CI: Answers = { [NAMED]: withCi, [P]: withCi };

test("where GitLab does not say whether it squashes, merging is still no button that fails", async () => {
  const { squash_on_merge: _, ...unsaid } = there;
  const gitlab = theirs(detail({ squashOnMerge: null }), {
    [`${P}/merge_requests/12`]: ok(unsaid),
  });
  const { all } = await readAs(gitlab);
  assert.ok(litIn(all).includes("merge"));
  await pressAll(gitlab, all);
});

test("with a pipeline that can start, what could start one is not lit, and its text by itself is", async () => {
  const gitlab = theirs(detail(), CI);
  const { all, whole } = await readAs(gitlab);
  assert.deepEqual(litIn(all), [
    "comment",
    "review",
    "approve",
    "edit",
    "labels",
    "assignees",
    "reviewers",
    "milestone",
    "comment",
    "resolve",
    "edit",
  ]);
  const edits = whole.can.filter(({ action }) => action === "edit");
  assert.deepEqual(
    edits.map(({ blocked, function_id, needs }) => [
      function_id,
      blocked?.name,
      needs?.map(({ field }) => field),
    ]),
    [
      ["gitlab::mr::edit-any", "needs_approval", ["title"]],
      ["gitlab::mr::edit", undefined, ["description"]],
    ]
  );
  const merge = all.find(({ action }) => action === "merge");
  assert.match(
    merge?.also?.[0] ?? "",
    /^Can start a pipeline, which may deploy/u
  );
  assert.deepEqual(
    merge?.needs?.map(({ field }) => field),
    ["remove_source_branch"]
  );
  await pressAll(gitlab, all);
});

const DRAFT = { detailedMergeStatus: "DRAFT_STATUS", draft: true };
test("a draft is made ready, a closed one opened, only where that starts nothing", async () => {
  const titled = { title: "Draft: Draft: Fix" };
  const draft = theirs(detail({ ...titled, ...DRAFT }), {
    [`${P}/merge_requests/12`]: ok({ ...there, ...titled }),
  });
  const ready = await readAs(draft);
  const action = ready.all.find((one) => one.action === "ready");
  assert.equal(action?.input.draft, false);
  assert.equal(action?.input.title, undefined);
  await pressAll(draft, ready.all);
  const closed = {
    [`${P}/merge_requests/12`]: ok({ ...there, state: "closed" }),
  };
  const quiet = theirs(detail({ state: "closed" }), closed);
  const again = await readAs(quiet);
  assert.ok(litIn(again.all).includes("reopen"));
  await pressAll(quiet, again.all);
  const loud = await readAs(
    theirs(detail({ state: "closed" }), { ...closed, ...CI })
  );
  assert.ok(!litIn(loud.all).includes("reopen"));
});

test("a title that is only a draft's mark can't be made ready", async () => {
  const { all } = await readAs(
    theirs(detail({ ...DRAFT, title: "Draft: " }), {
      [`${P}/merge_requests/12`]: ok({ ...there, title: "Draft: " }),
    })
  );
  assert.ok(all.every(({ action }) => action !== "ready"));
});

test("while GitLab merges it by itself only what can't set it off is lit, and the rest asks", async () => {
  const gitlab = theirs(
    detail({
      autoMergeEnabled: true,
      detailedMergeStatus: "CI_STILL_RUNNING",
    }),
    {
      [`${P}/merge_requests/12`]: ok({
        ...there,
        merge_when_pipeline_succeeds: true,
      }),
    }
  );
  const { all, whole } = await readAs(gitlab);
  assert.deepEqual(litIn(all), [
    "comment",
    "review",
    "stop_auto_merge",
    "edit",
  ]);
  // The approval that could set it off has its own button.
  const review = all.find(({ action }) => action === "review");
  // It says that nothing is sent for it, so nobody has to look for a field for its id.
  assert.deepEqual(
    review?.choices?.map(({ id, input }) => [id, input]),
    [["comment", {}]]
  );
  assert.deepEqual(whole.item.merge?.auto, {});
  for (const name of ["approve", "resolve"]) {
    assert.equal(all.find(({ action }) => action === name)?.asks, true, name);
  }
  assert.ok(all.every(({ action }) => action !== "auto_merge"));
  await pressAll(gitlab, all);
});

test("one set to delete its branch is not merged without asking, and says so", async () => {
  const { all } = await readAs(
    theirs(detail({ forceRemoveSourceBranch: true }), {
      [`${P}/merge_requests/12`]: ok({
        ...there,
        force_remove_source_branch: true,
      }),
    })
  );
  const merge = all.find(({ action }) => action === "merge");
  assert.equal(merge?.blocked?.name, "needs_approval");
  assert.equal(merge?.needs?.[0]?.value, true);
});

const saying = (author: string, body: string) => ({
  ...thread,
  notes: {
    nodes: thread.notes.nodes.map((one) => ({
      ...one,
      author: { name: author, username: author },
      body,
    })),
  },
});
test("a comment of somebody else's can't be changed, and a text that names somebody asks", async () => {
  const altered = async (author: string, body: string) => {
    const { whole } = await readAs(theirs(detail(), {}, saying(author, body)));
    return whole.talk[0]?.can?.flatMap(({ action, blocked, input }) =>
      action === "edit" || action === "delete"
        ? [[action, blocked?.name, input.was]]
        : []
    );
  };
  assert.deepEqual(await altered("grace", "Why?"), []);
  assert.deepEqual(await altered("ada", "Why, @grace?"), [
    ["edit", "needs_approval", "Why, @grace?"],
    ["delete", "needs_approval", "Why, @grace?"],
  ]);
  const named = await readAs(
    theirs(detail({ description: "For @grace." }), {}, saying("ada", "Why?"))
  );
  const edits = named.whole.can.filter(({ action }) => action === "edit");
  assert.deepEqual(
    edits.map(({ blocked, input }) => [blocked?.name, input.was]),
    [
      [undefined, undefined],
      ["needs_approval", "For @grace."],
    ]
  );
});

test("a text with a line GitLab may carry out is not offered to be changed, and says why", async () => {
  const listed = "It answers:\n/healthz\nand no more.";
  const { all } = await readAs(
    theirs(detail({ description: listed }), {}, saying("ada", listed))
  );
  const texts = all.filter(
    ({ action, input }) => action === "edit" && input.was !== undefined
  );
  assert.deepEqual(
    texts.map(({ blocked, function_id }) => [function_id, blocked?.name]),
    [
      ["gitlab::mr::edit", undefined],
      ["gitlab::comment::edit", undefined],
    ]
  );
  for (const { blocked } of texts) {
    assert.match(blocked?.why ?? "", /begins with a slash and a word/u);
  }
});

const BEHIND = { divergedFromTargetBranch: true };
const updateIn = (all: readonly Action[]) =>
  all.find(({ action }) => action === "update_branch");
test("its branch is updated while the target has something new, where that starts nothing and can be done", async () => {
  const { all: current } = await readAs(
    theirs(detail({ divergedFromTargetBranch: false }))
  );
  assert.equal(updateIn(current), undefined);
  const gitlab = theirs(detail(BEHIND));
  const { all } = await readAs(gitlab);
  const update = updateIn(all);
  assert.equal(update?.function_id, "gitlab::mr::rebase");
  assert.equal(update.input.sha, HEAD);
  assert.equal(update.blocked, undefined);
  await press(gitlab, update);
  const { all: loud } = await readAs(theirs(detail(BEHIND), CI));
  assert.equal(updateIn(loud)?.blocked?.name, "needs_approval");
  const conflict = { conflicts: true, detailedMergeStatus: "CONFLICT" };
  const { all: stuck } = await readAs(
    theirs(detail({ ...BEHIND, ...conflict }))
  );
  assert.equal(updateIn(stuck)?.blocked?.name, "conflict");
  const { all: busy } = await readAs(
    theirs(detail({ ...BEHIND, rebaseInProgress: true }))
  );
  assert.match(updateIn(busy)?.blocked?.why ?? "", /rebasing it already/u);
});

const looksAtCommits = async (over: Fields) => {
  const gitlab = theirs(detail(over));
  await readAs(gitlab);
  return gitlab.sent.filter(({ path }) => path.endsWith("/commits")).length;
};

test("how it would merge is looked into only when it could go in now", async () => {
  assert.equal(await looksAtCommits({}), 1);
  assert.equal(
    await looksAtCommits({ detailedMergeStatus: "NOT_APPROVED" }),
    0
  );
});

test("a look at the project that fails lights nothing, and the item is there", async () => {
  const { all, whole } = await readAs(
    theirs(detail(), { [`${P}/hooks`]: refusal(429) })
  );
  assert.deepEqual(litIn(all), []);
  assert.equal(whole.item.key, "12");
});

test("an issue they opened can be worked on, one of somebody else's tells them, so it asks", async () => {
  const own = theirs(issueAs());
  const { all } = await readAs(own, ISSUE);
  assert.deepEqual(litIn(all), [
    "comment",
    "edit",
    "edit",
    "labels",
    "assignees",
    "milestone",
    "close",
    "edit",
  ]);
  await pressAll(own, all);
  const other = await readAs(
    theirs(issueAs(), {
      [`${P}/issues/3`]: ok({ ...issue, assignees: [user], author: somebody }),
    }),
    ISSUE
  );
  assert.deepEqual(litIn(other.all), []);
});
