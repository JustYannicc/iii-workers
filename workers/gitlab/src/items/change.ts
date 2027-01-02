// What a click on the pages of merge requests and issues does. Each change is one function that asks the
// person, without the question: the same input, read by the same contract, and the same code after the
// approval (`acts` of each module). A change takes only its own fields, so what the log says was done is
// what was done, and none of them does more than its button said.
import { Effect } from "effect";
import type { Schema } from "effect";
import { implement } from "iii-effect";
import { change, clicked } from "item-pages";
import { ChangeRefused } from "item-pages/click";

import { acts as pipelines } from "../ci-changes.ts";
import { acts as comments } from "../comments.ts";
import {
  approveMr,
  changeItem,
  closeIssue,
  commentIssue,
  commentMr,
  deleteComment,
  editComment,
  editIssue,
  editMr,
  mergeMr,
  rebaseMr,
  replyMr,
  retryPipeline,
  reviewMr,
  stopAutoMerge,
} from "../contracts.ts";
import { listClicks, SHOWN_AUTO } from "../contracts/items-click.ts";
import { isDraft } from "../follows.ts";
import { acts as issues } from "../issue-changes.ts";
import { acts as mrs } from "../mr-changes.ts";
import { acts as reviews } from "../mr-review.ts";
import { acts as work } from "../mr-work.ts";
import { Mr, noneMerges } from "../own.ts";
import { get, mrAt } from "../requests.ts";
import type { Which } from "../requests.ts";
import { settings } from "../settings.ts";
import type { Auto } from "./also.ts";
import { clicks, holdsSmall, isSmall, itemOf } from "./small.ts";

const NUMBER = /^\d{1,20}$/u;
/** What every one of them names the item with. */
const THING = ["account", "iid", "project", "title_now"];
const COMMENT = [...THING, "comment_id", "kind", "was"];
const THREAD = [
  ...THING,
  "discussion_id",
  "thread_author",
  "thread_starts_with",
];
const MERGE = [
  ...THING,
  "checks",
  "ci_off",
  "deploys_to",
  "into",
  "may_rebase",
  "remove_source_branch",
  "sha",
  "squash",
];
const PEOPLE = ["add_assignees", "remove_assignees"];
const LABELS = ["add_labels", "remove_labels"];
const TEXTS = ["description", "title", "was"];

type Given = Readonly<Record<string, Schema.Json>>;

const otherwise = (said: string) =>
  new ChangeRefused({ code: "changed", said: `${said} Nothing was changed.` });

/**
 * Whether it is set to merge by itself is what the page showed, read now, since this can set that off: one
 * that was not is not changed unseen, and a call that does not say what was shown changes nothing. What
 * GitLab did not say then was shown as if it were, so any answer is one the person was warned of.
 */
const autoAsShown = (
  { account, iid, project }: Which,
  { [SHOWN_AUTO]: shown }: Given
) =>
  Effect.gen(function* lookAgain() {
    if (shown !== "not_set" && shown !== "set" && shown !== "unknown") {
      return yield* otherwise(
        "This call does not say whether the merge request was shown as set to merge by itself. Read it again."
      );
    }
    const mayMerge =
      noneMerges([yield* get(account, mrAt(project, iid), Mr)]) !== undefined;
    const isAsShown: Record<Auto, boolean> = {
      not_set: !mayMerge,
      set: mayMerge,
      unknown: true,
    };
    if (!isAsShown[shown]) {
      return yield* otherwise(
        mayMerge
          ? "It is, or may be, set to merge by itself by now, which this could set off. Read it again."
          : "It is no longer set to merge by itself. Read it again."
      );
    }
  });
const byAuto = { beside: [SHOWN_AUTO], first: autoAsShown };

/** Whether it is a draft is changed by the button that says so, never by the way in a new title. */
const keepsDraft = ({
  title,
  title_now,
}: {
  readonly title?: string | undefined;
  readonly title_now: string;
}) =>
  title === undefined || isDraft(title) === isDraft(title_now)
    ? Effect.void
    : Effect.fail(
        new ChangeRefused({
          code: "invalid",
          said: "This title would make it a draft, or no longer one. There is a button of its own for that. Nothing was changed.",
        })
      );

/** A change of a merge request's own fields: these, and nothing else of what an edit could do. */
const ofMr = (takes: readonly string[], is = {}) =>
  change({ act: mrs.edit, is, spec: editMr, takes: [...THING, ...takes] });
const ofIssue = (takes: readonly string[], is = {}) =>
  change({
    act: issues.edit,
    is,
    spec: editIssue,
    takes: [...THING, ...takes],
  });

const CHANGES = {
  delete_comment: change({
    act: comments.delete,
    spec: deleteComment,
    takes: COMMENT,
  }),
  edit_comment: change({
    act: comments.edit,
    spec: editComment,
    takes: [...COMMENT, "body"],
  }),
  issue_assignees: ofIssue(PEOPLE),
  issue_close: change({
    act: issues.close,
    spec: closeIssue,
    takes: [...THING, "comment"],
  }),
  issue_comment: change({
    act: issues.comment,
    spec: commentIssue,
    takes: [...THING, "body"],
  }),
  issue_edit: ofIssue(TEXTS),
  issue_labels: ofIssue(LABELS),
  issue_milestone: ofIssue(["milestone"]),
  issue_reopen: ofIssue(["state"], { state: "reopen" }),
  // The commit that was shown: a newer one is neither approved nor merged unseen.
  mr_approve: change({
    ...byAuto,
    act: mrs.approve,
    must: ["sha"],
    spec: approveMr,
    takes: [...THING, "sha"],
  }),
  mr_assignees: ofMr(PEOPLE),
  mr_auto_merge: change({
    act: mrs.merge,
    is: { when_pipeline_succeeds: true },
    must: ["sha"],
    spec: mergeMr,
    takes: [...MERGE, "when_pipeline_succeeds"],
  }),
  mr_close: ofMr(["state"], { state: "close" }),
  mr_comment: change({
    act: mrs.comment,
    spec: commentMr,
    takes: [...THING, "body", "on"],
  }),
  mr_draft: ofMr(["draft"], { draft: true }),
  mr_edit: change({
    act: mrs.edit,
    beside: [SHOWN_AUTO],
    first: (input, given) =>
      keepsDraft(input).pipe(Effect.andThen(autoAsShown(input, given))),
    spec: editMr,
    takes: [...THING, ...TEXTS],
  }),
  mr_labels: ofMr(LABELS),
  mr_merge: change({
    act: mrs.merge,
    must: ["sha"],
    spec: mergeMr,
    takes: MERGE,
  }),
  mr_milestone: ofMr(["milestone"]),
  mr_ready: change({
    ...byAuto,
    act: mrs.edit,
    is: { draft: false },
    spec: editMr,
    takes: [...THING, "draft"],
  }),
  mr_reopen: ofMr(["state"], { state: "reopen" }),
  mr_reply: change({
    act: mrs.reply,
    spec: replyMr,
    takes: [...THREAD, "body"],
  }),
  mr_rerun: change({
    act: pipelines.retry,
    spec: retryPipeline,
    takes: ["account", "pipeline_id", "project", "ref"],
  }),
  mr_resolve: change({
    act: mrs.reply,
    beside: [SHOWN_AUTO],
    // A thread that is opened again sets nothing off.
    first: (input, given) =>
      input.resolve === true ? autoAsShown(input, given) : Effect.void,
    must: ["resolve"],
    spec: replyMr,
    takes: [...THREAD, "resolve"],
  }),
  // With an approval its own contract wants the commit.
  mr_review: change({
    act: reviews.review,
    beside: [SHOWN_AUTO],
    first: (input, given) =>
      input.approve === true ? autoAsShown(input, given) : Effect.void,
    spec: reviewMr,
    takes: [...THING, "approve", "body", "comments", "sha"],
  }),
  mr_reviewers: ofMr(["add_reviewers", "remove_reviewers"]),
  mr_stop_auto_merge: change({
    act: work.stop,
    spec: stopAutoMerge,
    takes: THING,
  }),
  mr_unapprove: change({
    act: mrs.approve,
    is: { revoke: true },
    spec: approveMr,
    takes: [...THING, "revoke"],
  }),
  mr_update_branch: change({
    act: work.rebase,
    spec: rebaseMr,
    takes: [...THING, "sha"],
  }),
};

export const changeItemLive = implement(changeItem, (input) =>
  clicked(input, {
    change: settings.get.pipe(Effect.map(({ console_changes: may }) => may)),
    check: holdsSmall,
    clicks,
    isSmall,
    item: itemOf,
    names: {
      comment_id: NUMBER,
      discussion_id: /^[0-9a-f]{1,64}$/u,
      iid: NUMBER,
      pipeline_id: NUMBER,
      project: /^[\w.-]+(?:\/[\w.-]+)+$/u,
    },
    run: (given, steps) => CHANGES[input.do](given, steps),
  })
);

/** For the page: what was changed from it, so that a change the person did not make is seen. */
export const listClicksLive = implement(listClicks, () =>
  clicks.list.pipe(
    Effect.mapError(
      () =>
        new ChangeRefused({
          code: "unavailable",
          said: "What was changed from the console could not be read just now.",
        })
    )
  )
);
