// The functions written by hand that ask, each as the generated one beside it does: the same
// events mail the same people.
import {
  exact,
  exactList,
  listAt,
  quoted,
  richText,
  textAt,
  textsAt,
  valueAt,
  whole,
  wholeId,
  words,
} from "atlassian";
import type { Asks, Given, LineOf } from "atlassian";
import { quotedText } from "person-approval/line";

import { changesNothing } from "../lacks.ts";
import {
  byDocument,
  commentFormattingDropped,
  oneByOne,
  orInSteps,
  unsaidFormatting,
  unsaidValues,
  valuesDropped,
  valuesOrFormattingDropped,
} from "../names/dropped.ts";
import {
  commentAuthor,
  commentReadBy,
  commentSeenBy,
  commentText,
  fieldNames,
  issueTitle,
  newCommentReadBy,
  subtasks,
  transitionNames,
} from "../names/issues.ts";
import { projectName } from "../names/places.ts";
import { asks, has, issueOf } from "../names/reads.ts";
import type { Fails, Needs, Site } from "../names/reads.ts";
import { customFieldsAt, issueFields } from "../shows/fields.ts";
import { isId, isSaid } from "../transition.ts";
import {
  theComment,
  toCustomer,
  toWhom,
  unsaidReaders,
  wrongReaders,
} from "../visibility.ts";
import {
  commentWithin,
  isShortest,
  spelt,
  taking,
  takingAway,
  takingFormatting,
  timeLeft,
} from "./issues.ts";

type JiraAsks = Asks<Site, Fails, Needs>;

const theIssue = ({
  most,
  name,
  text,
}: Pick<LineOf<"issue">, "most" | "name" | "text">) =>
  `${wholeId(text("key"))} ${quoted(name("issue"), most)}`;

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

/** What an issue's change gives new, beside whom it is given to and its title. */
const CHANGES = {
  ...VALUES,
  add_labels: exactList("adding labels"),
  description_adf: richText("saying"),
  remove_labels: exactList("taking off labels"),
};

/** Why labels are refused that a call both replaces and changes one by one, or gives and takes. */
const oneWayForLabels = (given: Given) => {
  const adds = textsAt(given, "add_labels");
  const removes = textsAt(given, "remove_labels");
  if (
    adds.length + removes.length > 0 &&
    valueAt(given, "labels") !== undefined
  ) {
    return "give labels, which replaces all of them, or add_labels and remove_labels, not both";
  }
  const both = adds.find((label) => removes.includes(label));
  return both === undefined
    ? undefined
    : `${whole(both)} is in add_labels and in remove_labels`;
};

/** Jira's fields that have an input of their own here, by that input. */
const OWN = {
  assignee: "assignee_id",
  description: "description",
  duedate: "due_date",
  labels: "labels",
  priority: "priority",
  summary: "summary",
};
/** Why `fields` is refused: what stands in two places goes out once, and the person reads both. */
const ownInput =
  (inputs: Readonly<Record<string, string>>) =>
  (given: Given): string | undefined => {
    const [twice] = Object.entries(inputs).flatMap(([field, input]) => {
      const name = spelt(valueAt(given, "fields"), field);
      return name === undefined ? [] : [{ input, name }];
    });
    return twice === undefined
      ? undefined
      : `fields.${twice.name} is not taken: ${twice.input} is the input for it`;
  };

/** Why a text is refused that a call gives twice: plain, and as a document. */
const oneText = (given: Given, field: "description" | "text") =>
  valueAt(given, field) !== undefined &&
  valueAt(given, `${field}_adf`) !== undefined
    ? `give ${field} or ${field}_adf, not both`
    : undefined;

const newAssignee = (
  call: Pick<LineOf<string>, "given" | "holder" | "text">
) => {
  const value = valueAt(call.given, "assignee_id");
  if (value === undefined) {
    return "";
  }
  return value === null
    ? ", taking it from whoever has it"
    : `, giving it to ${call.holder(call.text("assignee_id"))}`;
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
          : ` under ${wholeId(text("parent"))} ${quoted(name("parent"), most)}`;
      return `Create the Jira ${whole(text("issue_type"))} ${quoted(text("summary"), most)} in ${whole(name("project"))} (${wholeId(text("project"))})${under}${newAssignee(call)}`;
    },
  }),
  mark: "sends",
  refusedFor: (given) =>
    NUMBER.test(textAt(given, "issue_type") ?? "")
      ? "issue_type has to be the type's name: a number tells the person nothing"
      : (ownInput({
          ...OWN,
          issuetype: "issue_type",
          parent: "parent",
          project: "project",
        })(given) ?? commentWithin(given, "fields")),
  why: "A new issue on a shared tracker; those the project tells are mailed.",
};

export const updateIssueMark: JiraAsks = {
  asks: asks({
    tooMuch: orInSteps(oneByOne),
    also: {
      ...CHANGES,
      summary: words("titled", whole),
      unchanged_since: exact("if unchanged since"),
    },
    stays: ["description_adf"],
    names: {
      fields,
      issue: issueTitle("key"),
      parent: issueTitle("fields.parent.key"),
      dropped: valuesOrFormattingDropped,
    },
    people: ["assignee_id"],
    said: ["assignee_id", "key"],
    says: (call) => {
      const parent = call.name("parent");
      return `Change ${theIssue(call)}, mailing its watchers${newAssignee(call)}${parent === "" ? "" : `, putting it under ${quoted(parent, call.most)}`}${takingFormatting("description", call)}`;
    },
  }),
  mark: "sends",
  refusedFor: (given) =>
    changesNothing(CHANGES)(given) !== undefined &&
    ["assignee_id", "labels", "summary"].every(
      (field) => valueAt(given, field) === undefined
    )
      ? "it names nothing to change"
      : (oneText(given, "description") ??
        oneWayForLabels(given) ??
        ownInput(OWN)(given) ??
        commentWithin(given, "fields") ??
        unsaidValues(given)),
  why: "Its watchers are mailed.",
};

export const deleteIssueMark: JiraAsks = {
  asks: asks({
    names: { issue: issueTitle("key"), subtasks },
    said: ["delete_subtasks", "key"],
    says: (call) => {
      const below = call.names("subtasks");
      const also =
        below.length === 0
          ? ""
          : ` and its subtasks ${below.map(wholeId).join(", ")}`;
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

export const transitionIssueMark: JiraAsks = {
  asks: asks({
    tooMuch: orInSteps(oneByOne),
    also: { comment: richText("commenting"), fields: issueFields(customOf) },
    names: {
      fields,
      issue: issueTitle("key"),
      ...transitionNames((given) => textAt(given, "to") ?? ""),
      seenBy: commentReadBy(issueOf, has("comment")),
      dropped: valuesDropped,
    },
    said: ["key", "to"],
    says: (call) => {
      const to = call.text("to");
      return `${toCustomer(call.given, "THE COMMENT")}Move ${theIssue(call)} ${taking(call.name("status"), call.name("transition"), isId(to) ? to : "")}, mailing its watchers${takingAway(call)}`;
    },
  }),
  mark: "sends",
  refusedFor: (given) =>
    (spelt(valueAt(given, "fields"), "description") === undefined
      ? undefined
      : "fields.description is not taken: jira::issues::update changes it, by description or description_adf") ??
    ownInput({ comment: "comment", status: "to" })(given) ??
    commentWithin(given, "fields") ??
    wrongReaders(given) ??
    unsaidValues(given) ??
    (isSaid(textAt(given, "to") ?? "", {
      status: textAt(given, "names", "status") ?? "",
      transition: textAt(given, "names", "transition") ?? "",
    })
      ? undefined
      : "to has to be the transition's id, or what names.transition or names.status says"),
  why: "Its watchers are mailed, and the workflow can act by itself.",
};

export const createCommentMark: JiraAsks = {
  asks: asks({
    also: { text: richText("saying") },
    names: { issue: issueTitle("key"), seenBy: newCommentReadBy },
    said: ["internal", "key"],
    says: (call) =>
      `${toWhom(call.given)}Comment on ${theIssue(call)}, mailing its watchers`,
  }),
  mark: "sends",
  refusedFor: unsaidReaders,
  why: "Its watchers are mailed.",
};

export const updateCommentMark: JiraAsks = {
  asks: asks({
    tooMuch: orInSteps(byDocument("text")),
    also: { text: richText("to say"), text_adf: richText("to say") },
    stays: ["text_adf"],
    names: {
      author: commentAuthor,
      dropped: commentFormattingDropped,
      issue: issueTitle("key"),
      seenBy: commentSeenBy,
      text: commentText,
    },
    said: ["id", "key"],
    says: (call) =>
      `${toCustomer(call.given)}Change ${theComment(call.name("author"), call.name("seenBy"))} on ${theIssue(call)}, mailing its watchers${takingFormatting("text", call)}${isShortest(call.most) ? "" : `, from ${quoted(call.name("text"), call.most, quotedText)}`}`,
  }),
  mark: "sends",
  refusedFor: (given) =>
    oneText(given, "text") ??
    (valueAt(given, "text") === undefined &&
    valueAt(given, "text_adf") === undefined
      ? "it needs text or text_adf"
      : unsaidFormatting(given, "text")),
  why: "Everyone who sees the issue reads it, and they are mailed.",
  without: {
    visible_to:
      "who sees the comment stays as it is, and names.seenBy says who that is",
  },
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
      `Delete for good, for everyone, the comment by ${whole(call.name("author"))} on ${theIssue(call)}: ${quoted(call.name("text"), call.most, quotedText)}`,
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
      `Log ${whole(call.text("time_spent"))} on ${theIssue(call)}, mailing its watchers${timeLeft(call, "adjust_estimate")}`,
  }),
  mark: "sends",
  why: "Others see it, and its watchers are mailed.",
};
