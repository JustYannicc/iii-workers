// A merge request or an issue of the person's own project as the pages of them have it, on one GitLab, and
// what a page does with what it is offered there.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { readItem } from "../src/contracts.ts";
import type { Action } from "../src/contracts/items-read.ts";
import { headOf, issue, note, ok, user, versionOf } from "./fixtures.ts";
import { data, issueNode, mrNode, questionOf, world } from "./items-world.ts";
import type { Fields } from "./items-world.ts";
import { answering, asksFolders, HEAD, NAMED, P, there } from "./own-world.ts";
import type { Answers } from "./own-world.ts";
import { fileOf, TWENTY } from "./work-world.ts";

const PLACE = { fullPath: "ada/engine", visibility: "private" };
const URL_OF = "https://gitlab.com/ada/engine/-";
const MAY = {
  canApprove: true,
  canMerge: true,
  createNote: true,
  pushToSourceBranch: true,
  updateMergeRequest: true,
};
export const detail = (over: Fields = {}) =>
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

export const thread = {
  id: "gid://gitlab/Discussion/6a9c",
  notes: {
    nodes: [
      {
        author: { name: "Ada", username: "ada" },
        body: "Why this?",
        createdAt: "2026-12-02T10:00:00Z",
        id: "gid://gitlab/Note/1127",
        system: false,
      },
    ],
  },
  resolvable: true,
  resolved: false,
  userPermissions: { resolveNote: true },
};

/** Their GitLab, with the item as GraphQL has it; a write gets what makes its function content. */
export const theirs = (
  item: Fields,
  answers: Answers = {},
  said: Schema.Json = thread,
  options: Parameters<typeof world>[2] = {}
) => {
  const has = {
    [`${P}/merge_requests/12/notes/1127`]: ok({ ...note, body: "Why this?" }),
    [`${P}/issues/3`]: ok({
      ...issue,
      assignees: [user],
      author: user,
      description: "It stops.",
    }),
    [`${P}/issues/3/notes/1127`]: ok({ ...note, body: "Why this?" }),
    [`${P}/merge_requests/12/versions`]: ok([versionOf(2)]),
    [`${P}/merge_requests/12/versions/2`]: ok({ diffs: [fileOf(TWENTY)] }),
  };
  // Of a draft, what follows needs no more than its number.
  const rest = answering({ ...has, ...answers }, { ...there, ...note });
  let isRebased = false;
  let isStopped = false;
  return world(
    (sent: Sent): Answer => {
      isStopped ||= sent.path.endsWith("/cancel_merge_when_pipeline_succeeds");
      isRebased ||= sent.path.endsWith("/rebase");
      if (sent.path === "/api/graphql" && !asksFolders(sent.body)) {
        const isTalk = questionOf(sent).query.includes("discussions(");
        return data({
          project: isTalk
            ? { item: { discussions: { nodes: [said], pageInfo: {} } } }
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
      if (sent.method === "PUT" && sent.path.endsWith("/issues/3")) {
        return ok(issue);
      }
      if (isRebased && sent.path.endsWith("/merge_requests/12")) {
        return ok({ ...there, sha: headOf(3) });
      }
      if (isStopped && sent.path.endsWith("/merge_requests/12")) {
        return ok({ ...there, merge_when_pipeline_succeeds: false });
      }
      // By its path or by its number, it is one project.
      const path =
        sent.path === NAMED ? NAMED : sent.path.replace(`${NAMED}/`, `${P}/`);
      // A write of its own answer is named with its method.
      return answers[`${sent.method} ${path}`] ?? rest({ ...sent, path });
    },
    undefined,
    options
  );
};
export type There = ReturnType<typeof theirs>;

const MR = "pull_request:gitlab.com/ada/engine#12";
export const readAs = async (gitlab: There, id = MR) => {
  const result = await gitlab.run(call(readItem, { id }));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { can, talk } = result.success;
  return {
    all: [...can, ...talk.flatMap((entry) => entry.can ?? [])],
    whole: result.success,
  };
};
export const isLit = ({ action, blocked }: Action) =>
  blocked === undefined && action !== "watch";
export const litIn = (all: readonly Action[]) =>
  all.flatMap((one) => (isLit(one) ? [one.action] : []));

const ON = { head_sha: headOf(2), new_line: 3, path: "src/a.ts", version: "2" };
const TYPED = new Map<string, Schema.Json>([
  ["add_assignees", ["ada"]],
  ["add_labels", ["urgent"]],
  ["add_reviewers", ["ada"]],
  ["body", "Done."],
  ["comment", "Done."],
  ["comments", [{ body: "Here.", on: ON }]],
  ["description", "In other words."],
  ["milestone", null],
  ["on", ON],
  ["title", "Fix the thing well"],
]);
type Choice = NonNullable<Action["choices"]>[number];
/** Presses it as a page does: the fixed input, what is chosen, and what is typed in. */
export const press = async (gitlab: There, action: Action, choice?: Choice) => {
  const needs = [...(action.needs ?? []), ...(choice?.needs ?? [])];
  const typed = needs.flatMap(({ field, of, value: begins }) => {
    const value =
      of === "boolean" && !TYPED.has(field) ? false : TYPED.get(field);
    // Whoever changes a draft's title leaves its mark: taking that away has a button of its own.
    const isDraftTitle =
      field === "title" && String(begins ?? "").startsWith("Draft:");
    const given = isDraftTitle ? "Draft: Fix it well" : value;
    return given === undefined ? [] : [[field, given] as const];
  });
  const pressed = defineFunction({
    description: "Whatever the page names.",
    // Whatever it fails with, said whole.
    error: Schema.Json,
    id: action.function_id,
    input: Schema.Record(Schema.String, Schema.Json),
    output: Schema.Json,
    readOnly: true,
  });
  // As the page does: what was fixed comes last.
  const input = {
    ...choice?.input,
    ...Object.fromEntries(typed),
    ...action.input,
  };
  const result = await gitlab.run(call(pressed, input));
  assert.equal(
    result._tag,
    "Success",
    `${action.action} ${choice?.id ?? ""} of ${action.function_id}: ${JSON.stringify(result)}`
  );
};
/** Every choice of it, or it alone. */
export const pressEach = async (
  gitlab: There,
  action: Action,
  choices: readonly (Choice | undefined)[] = action.choices ?? [undefined]
): Promise<void> => {
  const [first, ...rest] = choices;
  await press(gitlab, action, first);
  if (rest.length > 0) {
    await pressEach(gitlab, action, rest);
  }
};
/** One after another, as somebody would. */
export const pressAll = async (
  gitlab: There,
  all: readonly Action[]
): Promise<void> => {
  const [first, ...rest] = all.filter(isLit);
  if (first !== undefined) {
    await pressEach(gitlab, first);
    await pressAll(gitlab, rest);
  }
};

export const ISSUE = "issue:gitlab.com/ada/engine#3";
export const issueAs = (over: Fields = {}) =>
  issueNode(3, {
    description: "It stops.",
    title: issue.title,
    userPermissions: { createNote: true, updateIssue: true },
    webUrl: `${URL_OF}/issues/3`,
    ...over,
  });
