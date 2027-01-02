/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The functions written by hand that change something on a shared tracker. Each asks the person
// first: its line and what it takes are in marks/by-hand.ts, its handler beside the reads.
import { askedByHand, namesField, openInput } from "atlassian";
import { Schema } from "effect";

import {
  addWorklogMark,
  createCommentMark,
  createIssueMark,
  deleteCommentMark,
  deleteIssueMark,
  transitionIssueMark,
  updateCommentMark,
  updateIssueMark,
} from "../marks/by-hand.ts";
import {
  account,
  adf,
  ChangedSince,
  CommentNotAdded,
  CommentNotChanged,
  Failure,
  fieldsToSet,
  IssueKey,
  IssueNotChanged,
  lost,
  NumericId,
  PartsNotKept,
  Person,
  ProjectKey,
  READ_AS_WORDS,
  site,
  text,
  WouldLoseFormatting,
} from "./shared.ts";
import { Worklog } from "./worklogs.ts";

export const Comment = Schema.Struct({
  author: Schema.NullOr(Person),
  created: Schema.String,
  id: Schema.String,
  text: Schema.String.annotate({
    description: `The comment as plain text; formatting is not kept. ${READ_AS_WORDS}`,
  }),
  updated: Schema.String,
  visible_to: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Who alone can see the comment, such as role Administrators; absent when it is not restricted. names.seenBy of jira::comments::update has the same as: the role Administrators.",
    })
  ),
});
export type Comment = typeof Comment.Type;

export const Transition = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  to: Schema.String.annotate({ description: "The status it moves to." }),
});

export const createIssueAsked = askedByHand(
  {
    createsLinkedItem: true,
    title: "Create an issue",
    description:
      "Creates a Jira issue in a project. jira::issue-types::list and jira::create-fields::list say which types the project has and which fields each needs.",
    error: Failure,
    id: "jira::issues::create",
    input: openInput({
      account,
      assignee_id: Schema.optionalKey(
        Schema.String.annotate({
          description: "Who to assign, by account id (jira::users::search).",
        })
      ),
      description: Schema.optionalKey(
        text("Plain text; blank lines part paragraphs.")
      ),
      due_date: Schema.optionalKey(
        Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)).annotate({
          description: "YYYY-MM-DD.",
        })
      ),
      fields: fieldsToSet,
      issue_type: Schema.String.check(Schema.isMinLength(1)).annotate({
        description: "The issue type's name, such as Task or Bug.",
      }),
      labels: Schema.optionalKey(Schema.Array(Schema.String)),
      parent: Schema.optionalKey(IssueKey),
      priority: Schema.optionalKey(
        Schema.String.annotate({
          description: "The priority's name, such as High.",
        })
      ),
      project: ProjectKey,
      site,
      summary: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(255)
      ),
      names: namesField(createIssueMark),
    }),
    output: Schema.Struct({
      id: Schema.String,
      key: Schema.String,
      url: Schema.String,
    }),
  },
  createIssueMark
);
export const createIssue = createIssueAsked.contract;
export const describeCreateIssue = createIssueAsked.line;

/** Labels that are changed one by one. Jira takes none with a space in it. */
const labelsOf = (field: "add_labels" | "remove_labels", description: string) =>
  Schema.optionalKey(
    Schema.Array(
      Schema.String.check(
        Schema.isPattern(/^\S{1,255}$/u, {
          message: `Each label in ${field} needs 1 to 255 characters without spaces`,
        })
      )
    )
      .check(
        Schema.isMinLength(1, {
          message: `Give at least one label in ${field}`,
        }),
        Schema.isMaxLength(20, {
          message: `Give at most 20 labels in ${field}`,
        })
      )
      .annotate({ description })
  );

export const updateIssueAsked = askedByHand(
  {
    title: "Change an issue",
    description:
      "Changes fields of a Jira issue: summary, description, assignee, priority, labels, due date or any field by id. Fields left out stay as they are. Formatting that a new description loses (a table, a link) goes only when names.dropped says so; pictures and other parts no line can show always stay. To change the status, use jira::issues::transition.",
    error: Schema.Union([
      Failure,
      WouldLoseFormatting,
      PartsNotKept,
      ChangedSince,
      IssueNotChanged,
    ]),
    id: "jira::issues::update",
    input: openInput({
      account,
      add_labels: labelsOf(
        "add_labels",
        "Labels it gets beside those it has. Nobody else's change to its labels is lost by it."
      ),
      assignee_id: Schema.optionalKey(
        Schema.NullOr(Schema.String).annotate({
          description:
            "Who to assign, by account id; null leaves it unassigned.",
        })
      ),
      description: Schema.optionalKey(
        text(
          "Plain text, replacing the description; blank lines part paragraphs."
        )
      ),
      description_adf: adf(
        'The description as an Atlassian Document Format document, instead of description, to keep its formatting. Read the one there with jira::issues::get and fields ["description"], under extra. Change only the text in it: what no line can show the person, such as a picture, has to stay in it exactly as it is, and names.kept says it. Leave out the text of every mention beside those, and take the name for names.people from jira::users::search, not from the document: the person may have another one now.'
      ),
      due_date: Schema.optionalKey(
        Schema.NullOr(
          Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u))
        )
      ),
      fields: fieldsToSet,
      key: IssueKey,
      labels: Schema.optionalKey(
        Schema.Array(Schema.String).annotate({
          description:
            "The labels it has afterwards, replacing the ones before: names.dropped says which go. add_labels and remove_labels change single ones.",
        })
      ),
      priority: Schema.optionalKey(Schema.String),
      remove_labels: labelsOf(
        "remove_labels",
        "Labels it loses; the others stay."
      ),
      site,
      summary: Schema.optionalKey(
        Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255))
      ),
      unchanged_since: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "The updated of the issue as it was read. Fails with ChangedSince, changing nothing, when somebody changed it since.",
        })
      ),
      names: namesField(updateIssueMark),
    }),
    output: Schema.Struct({
      before: Schema.Record(Schema.String, Schema.Json).annotate({
        description:
          "The fields it changed as they were, in Jira's own shape, to put back.",
      }),
      key: Schema.String,
      lost,
    }),
  },
  updateIssueMark
);
export const updateIssue = updateIssueAsked.contract;
export const describeUpdateIssue = updateIssueAsked.line;

export const deleteIssueAsked = askedByHand(
  {
    title: "Delete an issue",
    description:
      "Deletes a Jira issue for good. An issue with subtasks is deleted only with delete_subtasks.",
    error: Failure,
    id: "jira::issues::delete",
    input: openInput({
      account,
      delete_subtasks: Schema.optionalKey(Schema.Boolean),
      key: IssueKey,
      site,
      names: namesField(deleteIssueMark),
    }),
    output: Schema.Struct({ key: Schema.String }),
  },
  deleteIssueMark
);
export const deleteIssue = deleteIssueAsked.contract;
export const describeDeleteIssue = deleteIssueAsked.line;

export const transitionIssueAsked = askedByHand(
  {
    title: "Move an issue to its next step",
    description:
      "Moves a Jira issue along its workflow, by a transition's id or name or the status it moves to, such as Done; optionally with a comment.",
    error: Failure,
    id: "jira::issues::transition",
    input: openInput({
      account,
      comment: Schema.optionalKey(text("A comment to add with the move.")),
      fields: fieldsToSet,
      key: IssueKey,
      site,
      to: Schema.String.check(Schema.isMinLength(1)).annotate({
        description:
          "The transition's id or name, or the name of the status it moves to. A number is always an id, never a name.",
      }),
      names: namesField(transitionIssueMark),
    }),
    output: Schema.Struct({
      before: Schema.Record(Schema.String, Schema.Json).annotate({
        description:
          "Its status and the fields it changed as they were, in Jira's own shape.",
      }),
      key: Schema.String,
      transition: Transition,
    }),
  },
  transitionIssueMark
);
export const transitionIssue = transitionIssueAsked.contract;
export const describeTransitionIssue = transitionIssueAsked.line;

export const createCommentAsked = askedByHand(
  {
    title: "Comment on an issue",
    description:
      "Adds a comment to a Jira issue, in the person's name. Not to a customer's request, an issue in a project of the type service_desk: jira-service-management::comments::create does that, and says whether the customer reads it.",
    error: Schema.Union([Failure, CommentNotAdded]),
    id: "jira::comments::create",
    input: openInput({
      account,
      key: IssueKey,
      site,
      text: text("Plain text; blank lines part paragraphs.").check(
        Schema.isMinLength(1)
      ),
      names: namesField(createCommentMark),
    }),
    output: Comment,
  },
  createCommentMark
);
export const createComment = createCommentAsked.contract;
export const describeCreateComment = createCommentAsked.line;

export const updateCommentAsked = askedByHand(
  {
    title: "Edit a comment",
    description:
      "Replaces the text of a comment on a Jira issue. Who may read it stays as it is. Formatting that a new text loses (a table, a link) goes only when names.dropped says so; pictures and other parts no line can show always stay.",
    error: Schema.Union([
      Failure,
      WouldLoseFormatting,
      PartsNotKept,
      CommentNotChanged,
    ]),
    id: "jira::comments::update",
    input: openInput({
      account,
      id: NumericId,
      key: IssueKey,
      site,
      text: Schema.optionalKey(
        text("Plain text; blank lines part paragraphs.").check(
          Schema.isMinLength(1)
        )
      ),
      text_adf: adf(
        "The comment as an Atlassian Document Format document, instead of text, to keep its formatting. Read the one there with jira::api::get-comment. Change only the text in it: what no line can show the person, such as a picture, has to stay in it exactly as it is, and names.kept says it. Leave out the text of every mention beside those, and take the name for names.people from jira::users::search, not from the document: the person may have another one now."
      ),
      names: namesField(updateCommentMark),
    }),
    output: Schema.Struct({
      ...Comment.fields,
      before: Schema.Struct({
        text: Schema.String.annotate({
          description: "What it said before, as plain text.",
        }),
        text_adf: Schema.optionalKey(
          Schema.Json.annotate({
            description: "The same as Jira had it, to put back.",
          })
        ),
      }),
      lost,
    }),
  },
  updateCommentMark
);
export const updateComment = updateCommentAsked.contract;
export const describeUpdateComment = updateCommentAsked.line;

export const deleteCommentAsked = askedByHand(
  {
    title: "Delete a comment",
    description: "Deletes a comment from a Jira issue.",
    error: Failure,
    id: "jira::comments::delete",
    input: openInput({
      account,
      id: NumericId,
      key: IssueKey,
      names: namesField(deleteCommentMark),
      site,
    }),
    output: Schema.Struct({ id: Schema.String }),
  },
  deleteCommentMark
);
export const deleteComment = deleteCommentAsked.contract;
export const describeDeleteComment = deleteCommentAsked.line;

export const addWorklogAsked = askedByHand(
  {
    title: "Log work on an issue",
    description:
      "Logs time on a Jira issue in the person's name, such as 1h 30m, optionally with a comment. The remaining estimate goes down by the time logged unless adjust_estimate says leave.",
    error: Failure,
    id: "jira::worklogs::add",
    input: openInput({
      account,
      adjust_estimate: Schema.optionalKey(
        Schema.Literals(["auto", "leave"]).annotate({
          description:
            "auto (the default) lowers the remaining estimate by the time logged; leave keeps it.",
        })
      ),
      comment: Schema.optionalKey(
        text("What the time went on, as plain text.")
      ),
      key: IssueKey,
      site,
      started: Schema.optionalKey(
        Schema.String.check(
          Schema.isPattern(
            /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u
          ),
          Schema.makeFilter(
            (value: string) =>
              !Number.isNaN(Date.parse(value)) || "not a date and time"
          )
        ).annotate({
          description:
            "When the work began, with its offset: 2026-12-08T09:00:00+01:00. Now unless given.",
        })
      ),
      time_spent: Schema.String.check(
        Schema.isPattern(/^\s*(?:\d+(?:\.\d+)?\s*[wdhm]\s*)+$/u)
      ).annotate({
        description:
          "How long, as Jira writes it: 1w 2d 3h 30m (weeks and days as the site counts them).",
      }),
      names: namesField(addWorklogMark),
    }),
    output: Worklog,
  },
  addWorklogMark
);
export const addWorklog = addWorklogAsked.contract;
export const describeAddWorklog = addWorklogAsked.line;
