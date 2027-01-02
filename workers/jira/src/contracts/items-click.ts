/* oxlint-disable no-redeclare -- a list and its type share a name. */
// What somebody clicks on the page of issues, as one function: only a page of iii's console may call it,
// and it asks for no approval, since the click is the person's own.
import { NotWhatWasApproved } from "atlassian";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { ChangeRefused, changeInput, changeOutput } from "item-pages/click";

import {
  ChangedSince,
  ChoiceNotFound,
  CommentNotAdded,
  CommentNotChanged,
  Failure,
  IssueNotChanged,
  PartsNotKept,
  WouldLoseFormatting,
} from "./shared.ts";

/** Every change a page can ask for, and no other: what jira::items::read offers. */
export const DOES = [
  "assignees",
  "comment",
  "delete_comment",
  "edit",
  "edit_comment",
  "labels",
  "move",
] as const;
export type Do = (typeof DOES)[number];

export const changeItem = defineFunction({
  calledBy:
    "The person, by a click on the issues page of iii's console; serve refuses every other worker, an agent's chat among them, and the function every call that is not a page's own.",
  callers: "app",
  description:
    "Only iii's console may call this, on a person's click; no agent and no other worker can. Carries out one change that jira::items::read offered, in the person's name and without an approval, by the same code and the same checks as the function that asks for one. Refuses every call unless the setting console_changes is on.",
  error: Schema.Union([
    ChangeRefused,
    ChangedSince,
    ChoiceNotFound,
    CommentNotAdded,
    CommentNotChanged,
    Failure,
    IssueNotChanged,
    NotWhatWasApproved,
    PartsNotKept,
    WouldLoseFormatting,
  ]),
  id: "jira::items::change",
  input: changeInput(DOES),
  // What goes in and comes out holds a person's words.
  observable: false,
  onBehalf: "sends",
  output: changeOutput,
  visibility: ["app"],
});
