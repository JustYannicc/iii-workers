/* oxlint-disable no-redeclare -- a list and its type share a name. */
// What somebody clicks on the pages of merge requests and issues, as one function: only a page of iii's
// console may call it, and it asks for no approval, since the click is the person's own.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { ChangeRefused, changeInput, changeOutput } from "item-pages/click";

import { NotWhatWasApproved } from "./asking.ts";
import { LineNotPlaced } from "./line-not-placed.ts";
import { NotDone } from "./not-done.ts";
import { Failure } from "./shapes.ts";

/** Every change a page can ask for, and no other: what gitlab::items::read offers. */
export const DOES = [
  "delete_comment",
  "edit_comment",
  "issue_assignees",
  "issue_close",
  "issue_comment",
  "issue_edit",
  "issue_labels",
  "issue_milestone",
  "issue_reopen",
  "mr_approve",
  "mr_assignees",
  "mr_auto_merge",
  "mr_close",
  "mr_comment",
  "mr_draft",
  "mr_edit",
  "mr_labels",
  "mr_merge",
  "mr_milestone",
  "mr_ready",
  "mr_reopen",
  "mr_reply",
  "mr_rerun",
  "mr_resolve",
  "mr_review",
  "mr_reviewers",
  "mr_stop_auto_merge",
  "mr_unapprove",
  "mr_update_branch",
] as const;
export type Do = (typeof DOES)[number];

/**
 * In `fixed`, whether the merge request was shown as set to merge by itself: set, not_set or unknown. A
 * change that could set that off does nothing when it is otherwise by then.
 */
export const SHOWN_AUTO = "auto_merge_shown";

export const changeItem = defineFunction({
  calledBy:
    "The person, by a click on the pull requests or issues page of iii's console; serve refuses every other worker, an agent's chat among them, and the function every call that is not a page's own.",
  callers: "app",
  description:
    "Only iii's console may call this, on a person's click; no agent and no other worker can. Carries out one change that gitlab::items::read offered, in the person's name and without an approval, by the same code and the same checks as the function that asks for one. Refuses every call unless the setting console_changes is on.",
  error: Schema.Union([
    ChangeRefused,
    Failure,
    LineNotPlaced,
    NotDone,
    NotWhatWasApproved,
  ]),
  id: "gitlab::items::change",
  input: changeInput(DOES),
  // What goes in and comes out holds a person's words.
  observable: false,
  onBehalf: "sends",
  output: changeOutput,
  visibility: ["app"],
});
