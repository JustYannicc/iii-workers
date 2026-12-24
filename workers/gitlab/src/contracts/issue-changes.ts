// Issues opened, changed, closed and commented on. GitLab tells those who follow an issue of each,
// so every one asks the person first.
import { Schema } from "effect";

import {
  keepsFirst,
  keepsOneLabel,
  letsRead,
  reminds,
  replacesLabels,
  who,
} from "../follows.ts";
import {
  after,
  ending,
  FOLLOWERS,
  GITLAB,
  labels,
  people,
  putOn,
  told,
  WATCHERS,
} from "../said.ts";
import { fitted, listing, quoted, whole } from "../words.ts";
import type { Phrase, Say } from "../words.ts";
import { asking, AskFailure, changesNothing, noCommandIn } from "./asking.ts";
import { Issue } from "./issues.ts";
import {
  account,
  Iid,
  Labels,
  NamedProject,
  nameNow,
  Note,
  optional,
  Usernames,
} from "./shapes.ts";

const issue = {
  account,
  iid: Iid,
  project: NamedProject,
  title_now: nameNow("issue's title"),
};
/** Which issue a call is about, as the person reads it. */
const issueOf = (
  {
    iid,
    project,
    title_now,
  }: {
    readonly iid: number;
    readonly project: string;
    readonly title_now: string;
  },
  most: number,
  say: Say
) =>
  say({
    brief: `issue ${project}#${iid} ${quoted(title_now, most)}`,
    full: `GitLab issue #${iid} ${quoted(title_now, most)} of ${project}`,
  });

const DueDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
const assignees = optional(
  Usernames,
  "Who it is assigned to, by username without the @; replaces the ones it has, empty for nobody."
);
const OPEN_TO_ALL: Phrase = {
  brief: "NOT CONFIDENTIAL",
  full: "not confidential: all who see the project read it",
};
/** Who can read it, said both ways: false opens it to more people. */
const readBy = (say: Say, confidential: boolean | undefined) =>
  confidential !== undefined &&
  (confidential ? "confidential" : say(OPEN_TO_ALL));

/** Ruby's blanks, which are not JavaScript's: GitLab takes a description of nothing else for none. */
const BLANK = /^\p{White_Space}*$/u;
const isBlank = (text: string | undefined): text is undefined =>
  text === undefined || BLANK.test(text);
/** What an issue without a description gets, through the API as on its page. */
const TEMPLATE: Phrase = {
  brief: "ADDS PROJECT'S TEMPLATE, MAY TELL PEOPLE, RUN COMMANDS",
  full: "Adds the project's own template, if any, which may tell people and run /commands",
  spare: "Adds the project's template, may tell people, run /commands",
};

export const { contract: createIssue, describe: describeCreateIssue } = asking({
  description: "Opens a GitLab issue in a project.",
  error: AskFailure,
  id: "gitlab::issue::create",
  input: Schema.Struct({
    account,
    assignees,
    confidential: optional(
      Schema.Boolean,
      "true: only project members may read it. false, and unless given: everyone who sees the project."
    ),
    description: optional(
      Schema.String,
      "The description, Markdown, without /commands. Without one GitLab takes the project's default template, if it has one, and runs the /commands in it."
    ),
    due_date: optional(DueDate, "When it is due, as YYYY-MM-DD."),
    labels: optional(
      Labels,
      "Labels to put on it. GitLab makes one the project does not have yet."
    ),
    milestone: optional(
      Schema.NonEmptyString,
      "The milestone to put it in, by title."
    ),
    project: NamedProject,
    title: Schema.NonEmptyString,
  }),
  line: ({
    account: as,
    assignees: whom,
    // What GitLab takes when a call does not say.
    confidential = false,
    description,
    due_date,
    labels: put,
    milestone,
    project,
    title,
  }) => {
    const follows = [
      isBlank(description) && TEMPLATE,
      keepsOneLabel(put),
      keepsFirst(whom),
      letsRead(whom, confidential),
      reminds(due_date),
      told(who(WATCHERS, { labels: put, people: whom }), title, description),
    ];
    return fitted(
      (most, say) =>
        `Open ${say(GITLAB)}issue ${quoted(title, most)} in ${project}${after(
          // Any new issue is open unless a call says otherwise: short of room, without who reads it.
          confidential
            ? "confidential"
            : say({ ...OPEN_TO_ALL, spare: "not confidential" }),
          whom !== undefined && `assignees ${people(whom)}`,
          !isBlank(description) && `description ${quoted(description, most)}`,
          put !== undefined && `labels ${putOn(put)}`,
          milestone !== undefined && `milestone ${whole(milestone)}`,
          due_date !== undefined && `due ${due_date}`
        )}${ending(say, ...follows)}`,
      as
    );
  },
  output: Issue,
  wrong: noCommandIn(({ description }) => description),
});

const EditInput = Schema.Struct({
  ...issue,
  add_labels: optional(
    Labels,
    "Labels to add. GitLab makes one the project does not have yet."
  ),
  assignees,
  confidential: optional(
    Schema.Boolean,
    "true: only project members may read it. false: everyone who sees the project."
  ),
  description: optional(
    Schema.String,
    "The new description, Markdown, without /commands."
  ),
  due_date: optional(
    Schema.NullOr(DueDate),
    "When it is due, as YYYY-MM-DD; null clears it."
  ),
  milestone: optional(
    Schema.NullOr(Schema.NonEmptyString),
    "The milestone, by title; null takes it out."
  ),
  remove_labels: optional(Labels, "Labels to take off."),
  state: optional(Schema.Literals(["close", "reopen"]), "Close or reopen it."),
  title: optional(Schema.NonEmptyString, "The new title."),
});

export const { contract: editIssue, describe: describeEditIssue } = asking({
  description:
    "Changes a GitLab issue: its title, description, labels, assignees, due date or milestone; closes or reopens it. Fields left out stay as they are; before in the answer is the issue as it was.",
  error: AskFailure,
  id: "gitlab::issue::edit",
  input: EditInput,
  line: ({
    account: as,
    add_labels,
    assignees: whom,
    confidential,
    description,
    due_date,
    milestone,
    remove_labels,
    state,
    title,
    ...which
  }) => {
    const follows = [
      replacesLabels(add_labels),
      keepsOneLabel(add_labels),
      keepsFirst(whom),
      letsRead(whom, confidential),
      state !== "close" && reminds(due_date),
      told(
        who(FOLLOWERS, {
          changes: whom !== undefined,
          labels: add_labels,
          people: whom,
        }),
        title,
        description
      ),
    ];
    return fitted(
      (most, say) =>
        `Change ${issueOf(which, most, say)}: ${listing(
          state,
          title !== undefined && `title ${quoted(title, most)}`,
          readBy(say, confidential),
          whom !== undefined && `assignees now ${people(whom)}`,
          description !== undefined &&
            `description ${quoted(description, most)}`,
          add_labels !== undefined && `label ${putOn(add_labels)}`,
          remove_labels !== undefined && `unlabel ${labels(remove_labels)}`,
          milestone !== undefined &&
            (milestone === null
              ? "no milestone"
              : `milestone ${whole(milestone)}`),
          due_date !== undefined &&
            (due_date === null ? "no due date" : `due ${due_date}`)
        )}${ending(say, ...follows)}`,
      as
    );
  },
  output: Schema.Struct({ ...Issue.fields, before: Issue }),
  wrong: (input) =>
    noCommandIn<typeof EditInput.Type>(({ description }) => description)(
      input
    ) ?? changesNothing(Object.keys(input), Object.keys(issue)),
});

export const { contract: closeIssue, describe: describeCloseIssue } = asking({
  description: "Closes a GitLab issue, with a comment first if one is given.",
  error: AskFailure,
  id: "gitlab::issue::close",
  input: Schema.Struct({
    ...issue,
    comment: optional(
      Schema.NonEmptyString,
      "Why it is closed, Markdown, without /commands."
    ),
  }),
  line: ({ account: as, comment, ...which }) => {
    const follows = [told(FOLLOWERS, comment)];
    return fitted(
      (most, say) =>
        `Close ${issueOf(which, most, say)}${comment === undefined ? "" : `, commenting ${quoted(comment, most)}`}${ending(say, ...follows)}`,
      as
    );
  },
  output: Issue,
  wrong: noCommandIn(({ comment }) => comment),
});

export const { contract: commentIssue, describe: describeCommentIssue } =
  asking({
    description: "Comments on a GitLab issue as the account.",
    error: AskFailure,
    id: "gitlab::issue::comment",
    input: Schema.Struct({
      ...issue,
      body: Schema.NonEmptyString.annotate({
        description: "The comment, Markdown, without /commands.",
      }),
    }),
    line: ({ account: as, body, ...which }) => {
      const follows = [told(FOLLOWERS, body)];
      return fitted(
        (most, say) =>
          `Comment ${quoted(body, most)} on ${issueOf(which, most, say)}${ending(say, ...follows)}`,
        as
      );
    },
    output: Note,
    wrong: noCommandIn(({ body }) => body),
  });
