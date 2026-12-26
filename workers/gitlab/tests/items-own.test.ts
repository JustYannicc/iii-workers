// In the person's own project the plain functions run without asking, each only where its conditions hold.
// What a page is offered as pressable is pressed here, at the GitLab it was read from: none may refuse.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { readItem } from "../src/contracts.ts";
import type { Action } from "../src/contracts/items-read.ts";
import { issue, note, ok, user } from "./fixtures.ts";
import { data, issueNode, mrNode, questionOf, world } from "./items-world.ts";
import type { Fields } from "./items-world.ts";
import {
  answering,
  asksFolders,
  HEAD,
  mine,
  NAMED,
  P,
  refusal,
  somebody,
  there,
} from "./own-world.ts";
import type { Answers } from "./own-world.ts";

const PLACE = { fullPath: "ada/engine", visibility: "private" };
const URL_OF = "https://gitlab.com/ada/engine/-";
const MAY = {
  canApprove: true,
  canMerge: true,
  createNote: true,
  pushToSourceBranch: true,
  updateMergeRequest: true,
};
const detail = (over: Fields = {}) =>
  mrNode(12, {
    availableAutoMergeStrategies: [],
    description: there.description,
    diffHeadSha: HEAD,
    project: PLACE,
    sourceBranch: there.source_branch,
    sourceProject: PLACE,
    squashOnMerge: false,
    title: there.title,
    userPermissions: MAY,
    webUrl: `${URL_OF}/merge_requests/12`,
    ...over,
  });

const thread = {
  id: "gid://gitlab/Discussion/6a9c",
  notes: {
    nodes: [
      {
        author: { name: "Ada", username: "ada" },
        body: "Why this?",
        createdAt: "2026-12-02T10:00:00Z",
        id: "gid://gitlab/Note/1",
        system: false,
      },
    ],
  },
  resolvable: true,
  resolved: false,
  userPermissions: { resolveNote: true },
};

/** Their GitLab, with the item as GraphQL has it; a write gets what makes its function content. */
const theirs = (item: Fields, answers: Answers = {}) => {
  const rest = answering(answers, { ...there, ...note });
  return world((sent: Sent): Answer => {
    if (sent.path === "/api/graphql" && !asksFolders(sent.body)) {
      const isTalk = questionOf(sent).query.includes("discussions(");
      return data({
        project: isTalk
          ? { item: { discussions: { nodes: [thread], pageInfo: {} } } }
          : { issue: item, mergeRequest: item },
      });
    }
    if (sent.path.endsWith("/approvals")) {
      return ok({ approved_by: [] });
    }
    if (sent.method === "POST" && sent.path.endsWith("/discussions")) {
      return ok({ id: "6a9c", individual_note: true, notes: [note] });
    }
    if (sent.method === "PUT" && sent.path.includes("/discussions/")) {
      return ok({ id: "6a9c", individual_note: false, notes: [note] });
    }
    if (sent.method === "PUT" && sent.path.includes("/issues/")) {
      return ok(issue);
    }
    // By its path or by its number, it is one project.
    const path =
      sent.path === NAMED ? NAMED : sent.path.replace(`${NAMED}/`, `${P}/`);
    return rest({ ...sent, path });
  });
};
type There = ReturnType<typeof theirs>;

const MR = "pull_request:gitlab.com/ada/engine#12";
const readAs = async (gitlab: There, id = MR) => {
  const result = await gitlab.run(call(readItem, { id }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { can, talk } = result.success;
  return {
    all: [...can, ...talk.flatMap((entry) => entry.can ?? [])],
    whole: result.success,
  };
};
const isLit = ({ action, blocked }: Action) =>
  blocked === undefined && action !== "watch";
const litIn = (all: readonly Action[]) =>
  all.flatMap((one) => (isLit(one) ? [one.action] : []));

const TYPED = new Map<string, Schema.Json>([
  ["add_labels", ["bug"]],
  ["body", "Done."],
  ["comment", "Done."],
  ["description", "In other words."],
  ["milestone", null],
  ["title", "Fix the thing well"],
]);
/** Presses it as a page does: the fixed input, the first choice, and what is typed in. */
const press = async (gitlab: There, action: Action) => {
  const typed = (action.needs ?? []).flatMap(({ field }) => {
    const value = TYPED.get(field);
    return value === undefined ? [] : [[field, value] as const];
  });
  const pressed = defineFunction({
    description: "Whatever the page names.",
    id: action.function_id,
    input: Schema.Record(Schema.String, Schema.Json),
    output: Schema.Json,
    readOnly: true,
  });
  const input = {
    ...action.input,
    ...action.choices?.[0]?.input,
    ...Object.fromEntries(typed),
  };
  const result = await gitlab.run(call(pressed, input));
  assert.equal(
    result._tag,
    "Success",
    `${action.action} of ${action.function_id}: ${JSON.stringify(result)}`
  );
};
/** One after another, as somebody would. */
const pressAll = async (
  gitlab: There,
  all: readonly Action[]
): Promise<void> => {
  const [first, ...rest] = all.filter(isLit);
  if (first !== undefined) {
    await press(gitlab, first);
    await pressAll(gitlab, rest);
  }
};

test("where nothing can start, all but closing it is lit, and every one of them runs", async () => {
  const gitlab = theirs(detail());
  const { all } = await readAs(gitlab);
  assert.deepEqual(litIn(all), [
    "comment",
    "approve",
    "merge",
    "draft",
    "edit",
    "labels",
    "comment",
    "resolve",
  ]);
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
  const { all } = await readAs(gitlab);
  assert.deepEqual(litIn(all), [
    "comment",
    "approve",
    "edit",
    "labels",
    "comment",
    "resolve",
  ]);
  const edits = all.filter(({ action }) => action === "edit");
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
  assert.deepEqual(merge?.also, ["Can start a pipeline, which may deploy"]);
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
  assert.equal(action?.input.title, "Fix");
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

test("while GitLab merges it by itself only a comment is lit, and what could set it off asks", async () => {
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
  assert.deepEqual(litIn(all), ["comment"]);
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

const ISSUE = "issue:gitlab.com/ada/engine#3";
const issueAs = (over: Fields = {}) =>
  issueNode(3, {
    description: "It stops.",
    title: issue.title,
    userPermissions: { createNote: true, updateIssue: true },
    webUrl: `${URL_OF}/issues/3`,
    ...over,
  });

test("an issue they opened can be worked on, one of somebody else's tells them, so it asks", async () => {
  const own = theirs(issueAs());
  const { all } = await readAs(own, ISSUE);
  assert.deepEqual(litIn(all), [
    "comment",
    "edit",
    "labels",
    "milestone",
    "close",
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
