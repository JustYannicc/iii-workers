// Issues opened, changed, closed and commented on. GitLab tells those who follow an issue of each,
// so each is two functions: one for the person's own projects, one that asks first (split).
import { Schema } from "effect";
import { quotedText } from "person-approval/line";

import {
  keepsFirst,
  keepsFirstOf,
  keepsOneLabel,
  letsRead,
  reminds,
  replacesLabels,
  who,
} from "../follows.ts";
import { OPEN_TO_ALL, TEMPLATE } from "../phrases.ts";
import { after, ending, GITLAB, labels, people, putOn, told } from "../said.ts";
import { isBlank } from "../texts.ts";
import { fitted, listing, quoted, whole } from "../words.ts";
import type { Say } from "../words.ts";
import { changesNothing, noCommandIn, split } from "./asking.ts";
import { Issue } from "./issues.ts";
import { edited, NotDone } from "./not-done.ts";
import { oneAssignee, singly, singlySaid, wrongPeople } from "./people.ts";
import {
  account,
  Day,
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
export const issueOf = (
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
    brief: `${project}#${iid} ${quoted(title_now, most)}`,
    full: `GitLab issue #${iid} ${quoted(title_now, most)} of ${project}`,
    small: `${project}#${iid} ${quoted(title_now, most)}`,
  });

const assignees = optional(
  Usernames,
  "Who it is assigned to, by username without the @; replaces the ones it has, empty for nobody."
);
/** Who can read it, said both ways: false opens it to more people. */
const readBy = (say: Say, confidential: boolean | undefined) =>
  confidential !== undefined &&
  (confidential ? "confidential" : say(OPEN_TO_ALL));

export const {
  contract: createIssueAny,
  describe: describeCreateIssueAny,
  own: createIssue,
} = split({
  title: "Create an issue",
  when: "the call has a description that is not blank, and names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)",
  createsLinkedItem: true,
  description: "Opens a GitLab issue in a project.",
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
    due_date: optional(Day, "When it is due, as YYYY-MM-DD."),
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
      told(who("watchers", { labels: put, people: whom }), title, description),
    ];
    return fitted(
      (most, say) =>
        `Open ${say(GITLAB)}issue ${quoted(title, most)} in ${project}${after(
          readBy(say, confidential),
          whom !== undefined && `assignees ${people(whom)}`,
          !isBlank(description) &&
            `description ${quoted(description, most, quotedText)}`,
          put !== undefined && `labels ${putOn(say, put)}`,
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
  ...oneAssignee,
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
    Schema.NullOr(Day),
    "When it is due, as YYYY-MM-DD; null clears it."
  ),
  milestone: optional(
    Schema.NullOr(Schema.NonEmptyString),
    "The milestone, by title; null takes it out."
  ),
  remove_labels: optional(Labels, "Labels to take off."),
  state: optional(Schema.Literals(["close", "reopen"]), "Close or reopen it."),
  title: optional(Schema.NonEmptyString, "The new title."),
  was: optional(
    Schema.String,
    "With description: the one that was read, all of it, empty for none. Nothing is changed when it says something else by now."
  ),
});

export const {
  contract: editIssueAny,
  describe: describeEditIssueAny,
  own: editIssue,
} = split({
  title: "Edit an issue",
  when: "the person opened the issue, confidential is left out, and the call names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20) and takes nobody else off",
  description:
    "Changes a GitLab issue: its title, description, labels, assignees, due date or milestone; closes or reopens it. Fields left out stay as they are; before in the answer is the issue as it was.",
  fails: NotDone,
  id: "gitlab::issue::edit",
  input: EditInput,
  line: ({
    account: as,
    add_assignees,
    add_labels,
    assignees: whom,
    confidential,
    description,
    due_date,
    milestone,
    remove_assignees,
    remove_labels,
    state,
    title,
    was,
    ...which
  }) => {
    const ones = {
      ...(add_assignees !== undefined && { add_assignees }),
      ...(remove_assignees !== undefined && { remove_assignees }),
    };
    const follows = [
      replacesLabels(add_labels),
      keepsOneLabel(add_labels),
      keepsFirstOf([whom], [add_assignees]),
      letsRead(whom ?? add_assignees, confidential),
      state !== "close" && reminds(due_date),
      told(
        who("followers", {
          changes: whom !== undefined,
          labels: add_labels,
          people: [...(whom ?? []), ...singly(ones)],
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
          ...singlySaid(ones),
          description !== undefined &&
            `description ${quoted(description, most, quotedText)}`,
          was !== undefined && `before ${quoted(was, most, quotedText)}`,
          add_labels !== undefined && `label ${putOn(say, add_labels)}`,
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
  output: Schema.Struct({ ...Issue.fields, ...edited(Issue) }),
  wrong: (input) =>
    noCommandIn<typeof EditInput.Type>(({ description }) => description)(
      input
    ) ??
    wrongPeople(input) ??
    (input.was !== undefined && input.description === undefined
      ? "was goes with description: the one that was read"
      : changesNothing(Object.keys(input), Object.keys(issue))),
});

export const {
  contract: closeIssueAny,
  describe: describeCloseIssueAny,
  own: closeIssue,
} = split({
  title: "Close an issue",
  when: "the person opened the issue, and the call names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)",
  description: "Closes a GitLab issue, with a comment first if one is given.",
  id: "gitlab::issue::close",
  input: Schema.Struct({
    ...issue,
    comment: optional(
      Schema.NonEmptyString,
      "Why it is closed, Markdown, without /commands."
    ),
  }),
  line: ({ account: as, comment, ...which }) => {
    const follows = [told(who("followers"), comment)];
    return fitted(
      (most, say) =>
        `Close ${issueOf(which, most, say)}${comment === undefined ? "" : `, commenting ${quoted(comment, most, quotedText)}`}${ending(say, ...follows)}`,
      as
    );
  },
  output: Issue,
  wrong: noCommandIn(({ comment }) => comment),
});

export const {
  contract: commentIssueAny,
  describe: describeCommentIssueAny,
  own: commentIssue,
} = split({
  title: "Comment on an issue",
  when: "the person opened the issue, and the call names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)",
  description: "Comments on a GitLab issue as the account.",
  id: "gitlab::issue::comment",
  input: Schema.Struct({
    ...issue,
    body: Schema.NonEmptyString.annotate({
      description: "The comment, Markdown, without /commands.",
    }),
  }),
  line: ({ account: as, body, ...which }) => {
    const follows = [told(who("followers"), body)];
    return fitted(
      (most, say) =>
        `Comment ${quoted(body, most, quotedText)} on ${issueOf(which, most, say)}${ending(say, ...follows)}`,
      as
    );
  },
  output: Note,
  wrong: noCommandIn(({ body }) => body),
});
