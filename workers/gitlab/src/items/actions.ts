// The one table of what a page can press, each with the worker's function for it. A change is two
// functions: one that runs without asking in the person's own project, and one that needs their approval
// of exactly that call. A page cannot ask for that yet, so what needs it is shown, and says so.
import type { Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";

import {
  approveMr,
  approveMrAny,
  closeIssue,
  closeIssueAny,
  commentIssue,
  commentIssueAny,
  commentMr,
  commentMrAny,
  deleteComment,
  editComment,
  editCommentAny,
  editIssue,
  editIssueAny,
  editMr,
  editMrAny,
  mergeMr,
  mergeMrAny,
  rebaseMr,
  rebaseMrAny,
  replyMr,
  replyMrAny,
  retryPipeline,
  reviewMr,
  reviewMrAny,
  stopAutoMerge,
  stopAutoMergeAny,
  watchIssue,
  watchMr,
} from "../contracts.ts";
import type { Action, Need } from "../contracts/items-read.ts";
import { quickActionIn } from "../texts.ts";

type Named = Pick<FunctionSpec<never, unknown, unknown>, "id">;
interface Pair {
  /** Asks the person, and does it in any project. */
  readonly any: Named;
  /** What the page calls it, where one entry has several under one name. */
  readonly called?: string;
  /** Runs without asking, where it concerns nobody else. */
  readonly own?: Named;
}

/** Of a comment by itself: nobody gives a deleted one back, so that asks everywhere. */
const OF_COMMENT = {
  delete_comment: { any: deleteComment, called: "delete" },
  edit_comment: { any: editCommentAny, called: "edit", own: editComment },
};

const FUNCTIONS = {
  issue: {
    ...OF_COMMENT,
    assignees: { any: editIssueAny, own: editIssue },
    close: { any: closeIssueAny, own: closeIssue },
    comment: { any: commentIssueAny, own: commentIssue },
    edit: { any: editIssueAny, own: editIssue },
    labels: { any: editIssueAny, own: editIssue },
    milestone: { any: editIssueAny, own: editIssue },
    reopen: { any: editIssueAny, own: editIssue },
  },
  pull_request: {
    ...OF_COMMENT,
    approve: { any: approveMrAny, own: approveMr },
    assignees: { any: editMrAny, own: editMr },
    auto_merge: { any: mergeMrAny },
    // Closing one stops its environments, so its plain function refuses it everywhere.
    close: { any: editMrAny },
    comment: { any: commentMrAny, own: commentMr },
    draft: { any: editMrAny, own: editMr },
    edit: { any: editMrAny, own: editMr },
    labels: { any: editMrAny, own: editMr },
    merge: { any: mergeMrAny, own: mergeMr },
    milestone: { any: editMrAny, own: editMr },
    ready: { any: editMrAny, own: editMr },
    reopen: { any: editMrAny, own: editMr },
    // An answer in a thread is a comment there.
    reply: { any: replyMrAny, called: "comment", own: replyMr },
    rerun: { any: retryPipeline },
    resolve: { any: replyMrAny, own: replyMr },
    review: { any: reviewMrAny, own: reviewMr },
    reviewers: { any: editMrAny, own: editMr },
    stop_auto_merge: { any: stopAutoMergeAny, own: stopAutoMerge },
    unapprove: { any: approveMrAny, own: approveMr },
    update_branch: { any: rebaseMrAny, own: rebaseMr },
  },
} as const satisfies Record<string, Record<string, Pair>>;

export type Input = Readonly<Record<string, Schema.Json>>;
type Blocked = NonNullable<Action["blocked"]>;

const NEEDS_APPROVAL: Blocked = {
  name: "needs_approval",
  why: "This needs your approval, and the web console can't ask for it yet. Do it on GitLab, or ask an agent in a chat.",
};

/** Why a text is not offered to be changed: its function refuses one with a command, whoever asks. */
export const commandIn = (text: string): Blocked | undefined =>
  quickActionIn(text) === undefined
    ? undefined
    : {
        why: "A line of it begins with a slash and a word, which GitLab may carry out. Change it on GitLab.",
      };

interface More {
  readonly also?: readonly string[];
  readonly asks?: boolean;
  /** Why it cannot be done now, whoever asks. */
  readonly blocked?: Blocked | undefined;
  readonly choices?: Action["choices"];
  readonly needs?: readonly Need[];
}

/** An action as the page gets it. `isFree`: the plain function would run here without asking. */
const actionOf = (
  name: string,
  { any, called = name, own }: Pair,
  isFree: boolean,
  input: Input,
  { also = [], asks = false, blocked, choices, needs }: More
): Action => {
  const runs = isFree ? own : undefined;
  const why = blocked ?? (runs === undefined ? NEEDS_APPROVAL : undefined);
  return {
    action: called,
    asks,
    function_id: (runs ?? any).id,
    input,
    ...(also.length > 0 && { also }),
    ...(why !== undefined && { blocked: why }),
    ...(choices !== undefined && { choices }),
    ...(needs !== undefined && { needs }),
  };
};

export const onMr = (
  name: keyof typeof FUNCTIONS.pull_request,
  isFree: boolean,
  input: Input,
  more: More = {}
) => actionOf(name, FUNCTIONS.pull_request[name], isFree, input, more);

export const onIssue = (
  name: keyof typeof FUNCTIONS.issue,
  isFree: boolean,
  input: Input,
  more: More = {}
) => actionOf(name, FUNCTIONS.issue[name], isFree, input, more);

/** A chat can follow it until it is done. It changes nothing for anybody. */
export const watching = (
  kind: keyof typeof FUNCTIONS,
  thing: Input
): Action => ({
  action: "watch",
  asks: false,
  function_id: (kind === "issue" ? watchIssue : watchMr).id,
  input: { thing },
});

export const need = (
  field: string,
  name: string,
  more: Partial<Omit<Need, "field" | "name">> = {}
): Need => ({ field, name, required: false, ...more });
