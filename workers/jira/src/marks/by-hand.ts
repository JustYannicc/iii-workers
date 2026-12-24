// The functions written by hand that ask, each as the generated one beside it does: the same
// events mail the same people.
import {
  exact,
  exactList,
  listAt,
  one,
  quoted,
  richText,
  textAt,
  valueAt,
  whole,
  words,
} from "atlassian";
import type { Asks, Given, LineOf } from "atlassian";
import { Effect } from "effect";

import {
  commentAuthor,
  commentSeenBy,
  commentText,
  fieldNames,
  issueTitle,
  subtasks,
  transitionsOf,
} from "../names/issues.ts";
import { projectName } from "../names/places.ts";
import { asks } from "../names/reads.ts";
import type { Fails, Needs, Site } from "../names/reads.ts";
import { customFieldsAt, issueFields } from "../shows/fields.ts";
import { findTransition } from "../transition.ts";

type JiraAsks = Asks<Site, Fails, Needs>;

const theIssue = ({
  most,
  name,
  text,
}: Pick<LineOf<"issue">, "most" | "name" | "text">) =>
  `${text("key")} ${quoted(name("issue"), most)}`;

const NUMBER = /^\d+$/u;
const customOf = ({ names }: LineOf<string>) => names("fields");
const fields = fieldNames(customFieldsAt("fields"));

const VALUES = {
  description: richText("saying"),
  due_date: exact("due"),
  fields: issueFields(customOf),
  labels: exactList("labels"),
  priority: exact("priority"),
};

const newAssignee = (
  call: Pick<LineOf<string>, "given" | "person" | "text">
) => {
  const value = valueAt(call.given, "assignee_id");
  if (value === undefined) {
    return "";
  }
  return value === null
    ? ", taking it from whoever has it"
    : `, giving it to ${whole(call.person(call.text("assignee_id")))}`;
};

export const createIssueMark: JiraAsks = {
  asks: asks({
    also: VALUES,
    names: {
      fields,
      parent: issueTitle("parent"),
      project: projectName("project"),
    },
    people: ["assignee_id"],
    said: ["assignee_id", "issue_type", "parent", "project", "summary"],
    says: (call) => {
      const { most, name, text } = call;
      const under =
        text("parent") === ""
          ? ""
          : ` under ${text("parent")} ${quoted(name("parent"), most)}`;
      return `Create the Jira ${whole(text("issue_type"))} ${quoted(text("summary"), most)} in ${whole(name("project"))} (${text("project")})${under}${newAssignee(call)}`;
    },
  }),
  mark: "sends",
  refusedFor: (given) =>
    NUMBER.test(textAt(given, "issue_type") ?? "")
      ? "issue_type has to be the type's name: a number tells the person nothing"
      : undefined,
  why: "A new issue on a shared tracker; those the project tells are mailed.",
};

export const updateIssueMark: JiraAsks = {
  asks: asks({
    also: { ...VALUES, summary: words("titled") },
    names: { fields, issue: issueTitle("key") },
    people: ["assignee_id"],
    said: ["assignee_id", "key"],
    says: (call) =>
      `Change ${theIssue(call)}, mailing its watchers${newAssignee(call)}`,
  }),
  mark: "sends",
  refusedFor: (given) =>
    [...Object.keys(VALUES), "assignee_id", "summary"].every(
      (field) => valueAt(given, field) === undefined
    )
      ? "it names nothing to change"
      : undefined,
  why: "Its watchers are mailed.",
};

export const deleteIssueMark: JiraAsks = {
  asks: asks({
    names: { issue: issueTitle("key"), subtasks },
    said: ["delete_subtasks", "key"],
    says: (call) => {
      const below = call.names("subtasks");
      const also =
        below.length === 0 ? "" : ` and its subtasks ${below.join(", ")}`;
      return `Delete ${theIssue(call)}${also} for good, for everyone (delete_subtasks ${textAt(call.given, "delete_subtasks") ?? "left out"})`;
    },
  }),
  mark: "sends",
  refusedFor: (given) =>
    listAt(given, "names", "subtasks").length > 0 &&
    valueAt(given, "delete_subtasks") !== true
      ? "Jira deletes an issue with subtasks only with delete_subtasks true"
      : undefined,
  why: "Takes it from everyone, with no bin.",
};

/** The status the transition a call names moves the issue to, found as the handler finds it. */
const newStatus = one<Site, Fails, Needs>({
  description:
    "The status the transition moves the issue to (jira::transitions::list).",
  of: ["to"],
  read: (given: Given, at) =>
    transitionsOf(at, textAt(given, "key") ?? "").pipe(
      Effect.map(
        (offered) => findTransition(offered, textAt(given, "to") ?? "")?.to
      )
    ),
});

export const transitionIssueMark: JiraAsks = {
  asks: asks({
    also: { comment: richText("commenting"), fields: issueFields(customOf) },
    names: { fields, issue: issueTitle("key"), status: newStatus },
    said: ["key", "to"],
    says: (call) =>
      `Move ${theIssue(call)} to ${whole(call.name("status"))}, mailing its watchers`,
  }),
  mark: "sends",
  why: "Its watchers are mailed, and the workflow can act by itself.",
};

export const createCommentMark: JiraAsks = {
  asks: asks({
    also: { text: richText("saying") },
    names: { issue: issueTitle("key") },
    said: ["key"],
    says: (call) => `Comment on ${theIssue(call)}, mailing its watchers`,
  }),
  mark: "sends",
  why: "Its watchers are mailed.",
};

export const updateCommentMark: JiraAsks = {
  asks: asks({
    also: { text: richText("to say") },
    names: {
      author: commentAuthor,
      issue: issueTitle("key"),
      seenBy: commentSeenBy,
    },
    said: ["id", "key"],
    says: (call) =>
      `Change the comment by ${whole(call.name("author"))}, still read by ${whole(call.name("seenBy"))}, on ${theIssue(call)}, mailing its watchers`,
  }),
  mark: "sends",
  why: "Everyone who sees the issue reads it, and they are mailed.",
};

export const deleteCommentMark: JiraAsks = {
  asks: asks({
    names: {
      author: commentAuthor,
      issue: issueTitle("key"),
      text: commentText,
    },
    said: ["id", "key"],
    says: (call) =>
      `Delete for good, for everyone, the comment by ${whole(call.name("author"))} on ${theIssue(call)}: ${quoted(call.name("text"), call.most)}`,
  }),
  mark: "sends",
  why: "Takes it from everyone, and the issue's watchers are mailed.",
};

export const addWorklogMark: JiraAsks = {
  asks: asks({
    also: {
      adjust_estimate: exact("time left"),
      comment: richText("saying"),
      started: exact("begun"),
    },
    names: { issue: issueTitle("key") },
    said: ["key", "time_spent"],
    says: (call) =>
      `Log ${whole(call.text("time_spent"))} on ${theIssue(call)}, mailing its watchers`,
  }),
  mark: "sends",
  why: "Others see it, and its watchers are mailed.",
};
