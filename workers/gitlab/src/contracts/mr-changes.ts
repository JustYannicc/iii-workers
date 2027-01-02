// Merge requests opened, changed, merged and reviewed. GitLab tells those who follow one of each,
// so each is two functions: one for the person's own projects, one that asks first (split).
import { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { followsMerge } from "../follows-merge.ts";
import {
  ASKS_OWNERS,
  drafted,
  isDraft,
  keepsFirst,
  keepsFirstOf,
  keepsOneLabel,
  newTitle,
  replacesLabels,
  TARGETS_MRS,
  who,
} from "../follows.ts";
import {
  MAY_REBASE,
  MAY_SQUASH,
  NOT_SQUASHED,
  NOT_TO_SQUASH,
  RETARGETS,
  SQUASHED,
  STOPS,
  THEN_DELETES,
  THEN_KEEPS,
  TO_SQUASH,
  UNAPPROVES,
} from "../phrases.ts";
import {
  after,
  CANCELS,
  closes,
  ending,
  GITLAB,
  labels,
  MAY_RUN,
  MERGES,
  people,
  putOn,
  SECRETS,
  told,
} from "../said.ts";
import { quickActionIn } from "../texts.ts";
import {
  fitted,
  isTight,
  listing,
  quoted,
  refSaid,
  settledRef,
  whole,
} from "../words.ts";
import type { Phrase, Say } from "../words.ts";
import {
  changesNothing,
  noCommandIn,
  split,
  STARTS_NOTHING,
} from "./asking.ts";
import { Checks, CHECKS, checksSaid } from "./checks.ts";
import { LineNotPlaced } from "./line-not-placed.ts";
import { Discussion, MergeRequest } from "./mrs.ts";
import { edited, NotDone, toldOnly } from "./not-done.ts";
import { numbered, OnLine, placeIn, wrongLine } from "./on-line.ts";
import {
  oneAssignee,
  oneReviewer,
  singly,
  singlySaid,
  wrongPeople,
} from "./people.ts";
import {
  account,
  FilePath,
  Iid,
  Labels,
  maybe,
  NamedProject,
  nameNow,
  Note,
  NumericId,
  optional,
  PlainRef,
  Sha,
  Username,
  Usernames,
} from "./shapes.ts";

export const mr = {
  account,
  iid: Iid,
  project: NamedProject,
  title_now: nameNow("merge request's title"),
};
interface Which {
  readonly iid: number;
  readonly project: string;
  readonly title_now: string;
}
/** Which merge request a call is about as GitLab writes it, for a line that has much else to say. */
const mrBy = ({ iid, project, title_now }: Which, most: number) =>
  `${project}!${iid} ${quoted(title_now, most)}`;
/** The same as the person reads it where there is room. */
export const mrOf = (which: Which, most: number, say: Say) =>
  say({
    brief: mrBy(which, most),
    full: `${say(GITLAB)}MR !${which.iid} ${quoted(which.title_now, most)} of ${which.project}`,
    small: mrBy(which, most),
  });

/** Which commits a merge or an approval covers. */
export const asOf = (say: Say, sha: string | undefined, tight = false) =>
  sha === undefined
    ? say({
        brief: tight ? "+LATER PUSHES" : " AND LATER PUSHES",
        full: ", later pushes too",
        spare: ", later pushes",
      })
    : say({
        brief: `@${sha.slice(0, 7)}`,
        full: ` at ${sha.slice(0, 8)}…`,
        spare: ` at ${sha.slice(0, 7)}`,
      });

/** Short of room, that it may squash is said with the rest that may follow (followsMerge). */
const squashed = (squash: boolean | undefined): Phrase => {
  if (squash === undefined) {
    return { ...MAY_SQUASH, spare: "" };
  }
  return squash ? SQUASHED : NOT_SQUASHED;
};
const toSquash = (squash: boolean | undefined) => {
  if (squash === undefined) {
    return MAY_SQUASH;
  }
  return squash ? TO_SQUASH : NOT_TO_SQUASH;
};
const byName = {
  assignees: optional(
    Usernames,
    "Who it is assigned to, by username without the @; replaces the ones it has, empty for nobody."
  ),
  reviewers: optional(
    Usernames,
    "Who is asked for a review, by username without the @; replaces the ones it has, empty for nobody."
  ),
};
const description = optional(
  Schema.String,
  "The description, Markdown, without /commands."
);

export const {
  contract: createMrAny,
  describe: describeCreateMrAny,
  own: createMr,
} = split({
  title: "Create a merge request",
  when: `${STARTS_NOTHING}, it does not delete the branch once merged, and the call names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)`,
  createsLinkedItem: true,
  description:
    "Opens a GitLab merge request from one branch into another. Start the title with 'Draft:' for a draft.",
  id: "gitlab::mr::create",
  input: Schema.Struct({
    account,
    ...byName,
    description,
    labels: optional(
      Labels,
      "Labels to put on it. GitLab makes one the project does not have yet."
    ),
    project: NamedProject,
    remove_source_branch: optional(
      Schema.Boolean,
      "true: delete the branch once merged. It is kept unless given, whatever the project's setting."
    ),
    source_branch: PlainRef,
    squash: optional(
      Schema.Boolean,
      "Squash its commits when it is merged; the project's setting unless given. A rule of the project or the target branch goes first; false is refused where the project always squashes."
    ),
    target_branch: optional(
      PlainRef,
      "The project's default branch unless given."
    ),
    title: Schema.NonEmptyString,
  }),
  line: ({
    account: as,
    assignees: whom,
    description: text,
    labels: put,
    project,
    remove_source_branch = false,
    reviewers,
    source_branch,
    squash,
    target_branch,
    title,
  }) => {
    const follows = [
      closes("Merging", title, text),
      MAY_RUN,
      keepsOneLabel(put),
      keepsFirst(reviewers, whom),
      !isDraft(title) && (reviewers ?? []).length === 0 && ASKS_OWNERS,
      told(
        who("watchers", {
          labels: put,
          people: [...(reviewers ?? []), ...(whom ?? [])],
        }),
        title,
        text
      ),
    ];
    return fitted(
      (most, say) =>
        `Open ${say(GITLAB)}MR ${quoted(title, most)} in ${project}${say({ brief: ": ", full: " from " })}${refSaid(say, source_branch)}${say({ brief: " to ", full: " into " })}${target_branch === undefined ? say({ brief: "default branch", full: "its default branch" }) : refSaid(say, target_branch)}${after(
          reviewers !== undefined && `reviewers ${people(reviewers)}`,
          whom !== undefined && `assignees ${people(whom)}`,
          text !== undefined && `description ${quoted(text, most, quotedText)}`,
          put !== undefined && `labels ${putOn(say, put)}`,
          say(toSquash(squash)),
          say(remove_source_branch ? THEN_DELETES : THEN_KEEPS)
        )}${ending(say, ...follows)}`,
      as
    );
  },
  output: MergeRequest,
  wrong: noCommandIn((input) => input.description),
});

/** What follows a change of a merge request, by the fields it changes, as GitLab's source has it. */
const followsEdit = ({
  description: text,
  state,
  target_branch,
  title,
  title_now,
}: {
  readonly description?: string;
  readonly state?: "close" | "reopen";
  readonly target_branch?: string;
  readonly title?: string;
  readonly title_now: string;
}): readonly (Phrase | false)[] => {
  const closed = state === "close";
  const moved = target_branch !== undefined;
  // GitLab looks again whether a set merge may go: no longer a draft, or titled as the project asks.
  const looked = title !== undefined || text !== undefined;
  const merges = looked && !moved && !closed && !isDraft(title ?? title_now);
  return [
    moved ? RETARGETS : closed && CANCELS,
    closed && STOPS,
    state === "reopen" && UNAPPROVES,
    !closed && drafted(title_now, title),
    !closed &&
      title !== undefined &&
      isDraft(title_now) &&
      !isDraft(title) &&
      ASKS_OWNERS,
    moved && SECRETS,
    merges && MERGES,
    (merges || moved || state !== undefined) && MAY_RUN,
  ];
};

const EditInput = Schema.Struct({
  ...mr,
  add_labels: optional(
    Labels,
    "Labels to add. GitLab makes one the project does not have yet."
  ),
  ...byName,
  ...oneAssignee,
  ...oneReviewer,
  description,
  draft: optional(
    Schema.Boolean,
    "true: make it a draft, which cannot merge. false: mark it ready. It changes the start of the title, a new one too."
  ),
  milestone: optional(
    Schema.NullOr(Schema.NonEmptyString),
    "The milestone, by title; null takes it out."
  ),
  remove_labels: optional(Labels, "Labels to take off."),
  state: optional(Schema.Literals(["close", "reopen"]), "Close or reopen it."),
  target_branch: optional(PlainRef, "The branch to merge into."),
  title: optional(
    Schema.NonEmptyString,
    "The new title; 'Draft:' first makes it a draft."
  ),
  was: optional(
    Schema.String,
    "With description: the one that was read, all of it, empty for none. Nothing is changed when it says something else by now."
  ),
});

/** What is wrong with an edit beside its people. */
const wrongEdit = (input: typeof EditInput.Type) => {
  if (input.was !== undefined && input.description === undefined) {
    return "was goes with description: the one that was read";
  }
  return newTitle(input) === ""
    ? "nothing is left of its title without Draft: give title too"
    : undefined;
};

export const {
  contract: editMrAny,
  describe: describeEditMrAny,
  own: editMr,
} = split({
  title: "Edit a merge request",
  when: `the merge request is not set to merge by itself, state is not close, for a new title, target or state it comes from this project, ${STARTS_NOTHING}, and the call names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20) and takes nobody else off`,
  description:
    "Changes a GitLab merge request: its title, description, target, labels, assignees or reviewers; closes or reopens it. Fields left out stay as they are; before in the answer is the merge request as it was.",
  fails: NotDone,
  id: "gitlab::mr::edit",
  input: EditInput,
  line: (input) => {
    const {
      account: as,
      add_labels,
      assignees: whom,
      description: text,
      draft,
      milestone,
      remove_labels,
      reviewers,
      state,
      target_branch,
      title,
      was,
      ...which
    } = input;
    const to = newTitle(input);
    const follows = [
      closes("Merging", title, text),
      ...followsEdit({
        ...input,
        ...(to !== undefined && { title: to }),
      }),
      replacesLabels(add_labels),
      keepsOneLabel(add_labels),
      keepsFirstOf(
        [reviewers, whom],
        [input.add_assignees, input.add_reviewers]
      ),
      told(
        who("followers", {
          changes: whom !== undefined || reviewers !== undefined,
          labels: add_labels,
          people: [...(whom ?? []), ...(reviewers ?? []), ...singly(input)],
        }),
        title,
        text
      ),
    ];
    return fitted(
      (most, say) =>
        `Change ${mrOf(which, most, say)}: ${listing(
          state,
          title !== undefined && `title ${quoted(title, most)}`,
          draft !== undefined && (draft ? "make it a draft" : "mark it ready"),
          target_branch !== undefined &&
            `${say({ brief: "", full: "merge " })}into ${refSaid(say, target_branch)}`,
          whom !== undefined && `assignees now ${people(whom)}`,
          reviewers !== undefined && `reviewers now ${people(reviewers)}`,
          ...singlySaid(input),
          text !== undefined && `description ${quoted(text, most, quotedText)}`,
          was !== undefined && `before ${quoted(was, most, quotedText)}`,
          add_labels !== undefined && `label ${putOn(say, add_labels)}`,
          remove_labels !== undefined && `unlabel ${labels(remove_labels)}`,
          milestone !== undefined &&
            (milestone === null
              ? "no milestone"
              : `milestone ${whole(milestone)}`)
        )}${ending(say, ...follows)}`,
      as
    );
  },
  output: Schema.Struct({ ...MergeRequest.fields, ...edited(MergeRequest) }),
  wrong: (input) =>
    noCommandIn<typeof EditInput.Type>((edit) => edit.description)(input) ??
    wrongPeople(input) ??
    wrongEdit(input) ??
    changesNothing(Object.keys(input), Object.keys(mr)),
});

/** GitLab merges at once unless told to wait. */
const mergesWhen = (say: Say, passes: boolean | undefined) =>
  passes === true
    ? say({ brief: " after CI", full: " once CI passes", spare: " after CI" })
    : " now";

export const {
  contract: mergeMrAny,
  describe: describeMergeMrAny,
  own: mergeMr,
} = split({
  title: "Merge a merge request",
  when: `sha is given and still the head, neither when_pipeline_succeeds nor remove_source_branch is true and the merge request itself is not set to delete its branch, its checks passed or it has none, the person opened it from a branch of the project, ${STARTS_NOTHING}, with CI/CD on no environment is up, GitLab never rebases it first, no other open merge request is set to merge by itself or has its head among these commits, the person opened every issue it closes, the project has no template for the message, and neither it nor its commits name anybody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)`,
  description:
    "Merges a GitLab merge request now, or once its pipeline succeeds with when_pipeline_succeeds. In a project with other people, merging asks. Always give sha, the head that was read. It is merged only when the answer's merged is true, otherwise why_not says what GitLab tells of why not; a refusal says why.",
  id: "gitlab::mr::merge",
  input: Schema.Struct({
    ...mr,
    checks: Checks.annotate({
      description: `What its checks say, word for word as gitlab::mr::view answers it in checks: ${CHECKS} The person reads it when approving, and nothing is merged when they say something else by then, unless they passed.`,
    }),
    ci_off: optional(
      Schema.Boolean,
      "true where CI/CD is off for the project, so that no pipeline can start, as gitlab::mr::view answers it; false unless given."
    ),
    deploys_to: optional(
      Schema.Array(Schema.NonEmptyString),
      "The environments that are up, which a pipeline of the merge may deploy to, exactly as gitlab::mr::view answers them; left out where it does. The person reads the first when approving, and nothing is merged when others are up by then."
    ),
    into: PlainRef.annotate({
      description:
        "The branch it merges into (target_branch of gitlab::mr::view). The person reads it when approving, and nothing is merged when it is another.",
    }),
    may_rebase: optional(
      Schema.Boolean,
      "Whether GitLab may rebase its commits onto the target before it merges them, as gitlab::mr::view answers it in may_rebase; false unless given. The person reads it when approving, and nothing is merged when the project says otherwise."
    ),
    merge_commit_message: optional(
      Schema.NonEmptyString,
      "The merge commit's message."
    ),
    remove_source_branch: Schema.Boolean.annotate({
      description:
        "Whether the branch it comes from is deleted after. The person reads it when approving; false fails when the merge request itself is set to delete it.",
    }),
    sha: optional(
      Sha,
      "The head commit that was read, whole (sha of gitlab::mr::diff or ::view). Merges only if it is still the head. Without it, whatever was pushed last goes in, read or not."
    ),
    squash: optional(
      Schema.Boolean,
      "Squash its commits into one; what the merge request and the project say unless given. false fails when they squash anyway, true when the project never does. A rule of the target branch may still forbid true, which GitLab does not tell."
    ),
    when_pipeline_succeeds: optional(
      Schema.Boolean,
      "Set it to merge by itself once the pipeline passes."
    ),
    without_agent_credits: optional(
      Schema.Boolean,
      "Remove whole agent credit lines from merge and squash commit messages. Left out: the person's own setting, where iii has one; the question before the merge then still shows the message with those lines, and agent_credits_removed in the answer says that they went. Otherwise keep the messages. Never changes the author."
    ),
  }),
  line: ({
    account: as,
    checks,
    ci_off,
    deploys_to,
    into,
    may_rebase,
    merge_commit_message,
    remove_source_branch,
    sha,
    squash,
    when_pipeline_succeeds,
    without_agent_credits,
    ...which
  }) => {
    const closing = closes("It", merge_commit_message);
    const tells = told(
      [...who("followers"), TARGETS_MRS],
      merge_commit_message
    );
    const merges = {
      ci_off,
      deploys_to,
      is_later: when_pipeline_succeeds,
      remove_source_branch,
      squash,
    };
    return fitted(
      (most, say, room) =>
        `Merge ${say({ brief: `${mrOf(which, most, say)}${asOf(say, sha, isTight(room))}`, full: mrOf(which, most, say), spare: mrBy(which, most) })} into ${settledRef(say, into, room)}${mergesWhen(say, when_pipeline_succeeds)}${say({ brief: "", full: asOf(say, sha) })}${after(
          say(checksSaid(checks, when_pipeline_succeeds)),
          may_rebase === true && say(MAY_REBASE),
          say(squashed(squash)),
          without_agent_credits === true &&
            say({
              brief: "without agent credits",
              full: "without agents' credit lines",
              spare: "no agent credits",
            }),
          merge_commit_message !== undefined &&
            `with the message ${quoted(merge_commit_message, most, quotedText)}`
        )}${ending(say, closing, followsMerge(merges, most, room), tells)}`,
      as
    );
  },
  output: Schema.Struct({
    ...MergeRequest.fields,
    ...toldOnly,
    agent_credits_removed: optional(
      Schema.Literal(true),
      "Only present when the worker removed credit lines from a message sent to GitLab, including for a later merge."
    ),
    merged: Schema.Boolean.annotate({
      description:
        "Whether it is merged now. False when GitLab only set it to merge later.",
    }),
    sha: maybe(Schema.String).annotate({
      description:
        "The head of the source branch. The commit on the target branch is another one after a squash or a merge commit.",
    }),
    why_not: optional(
      Schema.String,
      "When it is not merged: whether it is set to merge by itself, and what is known of why not, in words."
    ),
  }),
});

export const {
  contract: approveMrAny,
  describe: describeApproveMrAny,
  own: approveMr,
} = split({
  title: "Approve a merge request",
  when: "the merge request is not set to merge by itself",
  description:
    "Approves a GitLab merge request as the account, or takes the approval back. Always give sha, the head that was read; a refusal says why.",
  id: "gitlab::mr::approve",
  input: Schema.Struct({
    ...mr,
    revoke: optional(Schema.Boolean, "Take back the account's approval."),
    sha: optional(
      Sha,
      "The head commit that was read, whole (sha of gitlab::mr::diff or ::view). Approves only if it is still the head and its diff is the same. Leave it out only when the diff changed under the same head, and the person agreed to the current diff. Not with revoke."
    ),
  }),
  line: ({ account: as, revoke, sha, ...which }) =>
    fitted(
      (most, say) =>
        revoke === true
          ? `Take back the approval of ${mrOf(which, most, say)}${ending(say, told(who("followers")))}`
          : `Approve ${mrOf(which, most, say)}${asOf(say, sha)}${ending(say, MERGES, MAY_RUN, told(who("followers")))}`,
      as
    ),
  output: Schema.Struct({
    approved: Schema.Boolean,
    sha: optional(
      Schema.String,
      "The head commit that was approved. Missing when an approval is taken back, or when no sha was given and somebody pushed meanwhile."
    ),
  }),
  wrong: ({ revoke, sha }) =>
    revoke === true && sha !== undefined
      ? "sha goes with an approval, not with taking one back"
      : undefined,
});

/** The diff a comment's line is counted in: the one that was read, or whatever is newest by then. */
const inDiff = (
  say: Say,
  sha: string | undefined,
  version: number | undefined
) =>
  sha === undefined && version === undefined
    ? say({
        brief: "LATEST DIFF",
        full: "in its newest diff, later pushes too",
        spare: "in its newest diff, later pushes",
      })
    : listing(
        sha !== undefined &&
          say({
            brief: `DIFF @${sha.slice(0, 7)}`,
            full: `in its diff at ${sha.slice(0, 8)}…`,
          }),
        version !== undefined && `diff version ${version}`
      );

/** What is wrong with the fields that name a line one by one, or with the text. */
const wrongPlace = ({
  body,
  line,
  old_line,
  old_path,
  path,
  sha,
  version,
}: Readonly<
  Record<"body", string> &
    Record<"old_path" | "path" | "sha", string | undefined> &
    Record<"line" | "old_line" | "version", number | undefined>
>) =>
  (path === undefined) === (line === undefined && old_line === undefined) &&
  (path !== undefined ||
    (old_path === undefined && sha === undefined && version === undefined))
    ? quickActionIn(body)
    : "give path with line, old_line or both, or none of them; old_path, sha and version only with path";

export const {
  contract: commentMrAny,
  describe: describeCommentMrAny,
  own: commentMr,
} = split({
  title: "Comment on a merge request",
  when: "the call names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)",
  description:
    "Comments on a GitLab merge request as the account. With path and a line, the comment sits on that line of the diff and starts a thread: line for an added line, old_line for a removed one, both for an unchanged one. Give sha and version, as gitlab::mr::diff answered them with the line, or after a push the comment can land on another line.",
  fails: LineNotPlaced,
  id: "gitlab::mr::comment",
  input: Schema.Struct({
    ...mr,
    body: Schema.NonEmptyString.annotate({
      description: "The comment, Markdown, without /commands.",
    }),
    line: optional(Iid, "The line in the new version of the file."),
    old_line: optional(Iid, "The line in the old version of the file."),
    old_path: optional(
      FilePath,
      "For a renamed file: its path before; path unless given."
    ),
    on: optional(
      OnLine,
      "The line it is on in one object, as a page of several services has it, in place of path, line, old_line, old_path, sha and version. It also takes several lines."
    ),
    path: optional(FilePath, "The file the comment is on, as it is now."),
    sha: optional(
      Sha,
      "For a comment on a line: the head commit of the diff the line was read in, whole, from gitlab::mr::diff. The comment is pinned to that diff, or refused with LineNotPlaced. Without it, and without version, it is pinned to the newest diff, whatever was read."
    ),
    version: optional(
      NumericId,
      "For a comment on a line: the version of the diff the line was read in, from gitlab::mr::diff. Needed for a removed or unchanged line when that head has several, as after a change of the target branch."
    ),
  }),
  line: ({ account: as, body, on, ...rest }) => {
    const { line, old_line, old_path, path, sha, start, version, ...which } = {
      ...rest,
      ...placeIn(on),
    };
    const follows = [told(who("followers"), body)];
    return fitted(
      (most, say) =>
        `Comment ${quoted(body, most, quotedText)} on ${mrOf(which, most, say)}${after(
          path !== undefined && `at ${whole(path)}`,
          line !== undefined && `line ${line}`,
          old_line !== undefined && `line ${old_line} before`,
          start !== undefined && `from line ${numbered(start)} on`,
          old_path !== undefined && `then called ${whole(old_path)}`,
          path !== undefined && inDiff(say, sha, version)
        )}${ending(say, ...follows)}`,
      as
    );
  },
  output: Schema.Struct({
    discussion_id: Schema.String,
    note: Note,
    outdated: optional(
      Schema.Boolean,
      "true: the comment is on its line in the diff that was read, and GitLab left it there though a newer diff exists, as it does when that no longer has the line."
    ),
    placed: optional(
      Schema.Boolean,
      "For a comment on a line: whether GitLab has it on that line. True also when it moved it along to the newest diff, where the line can have another number: note.position. When false it is posted all the same, elsewhere or on no line: tell the person, and do not send it again."
    ),
    sha: optional(
      Schema.String,
      "For a comment on a line: the head commit of the diff note.position counts in. Another one than was given when GitLab moved the comment to the newest diff."
    ),
  }),
  wrong: ({ body, line, old_line, old_path, on, path, sha, version }) =>
    on !== undefined &&
    [line, old_line, old_path, path, sha, version].some(
      (one) => one !== undefined
    )
      ? "give on, or path with the fields beside it, not both"
      : (wrongLine(on) ??
        wrongPlace({ body, line, old_line, old_path, path, sha, version })),
});
/** What a reply does to its thread: answers it, resolves or reopens it, or both. */
const answering = (
  body: string | undefined,
  resolve: boolean | undefined,
  most: number
) => {
  const verb = resolve === true ? "resolve" : "reopen";
  if (body === undefined) {
    return verb === "resolve" ? "Resolve" : "Reopen";
  }
  return `Answer ${quoted(body, most, quotedText)} in${resolve === undefined ? "" : ` and ${verb}`}`;
};

export const {
  contract: replyMrAny,
  describe: describeReplyMrAny,
  own: replyMr,
} = split({
  title: "Reply to a review comment",
  when: "the merge request is not set to merge by itself, and the call names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)",
  description:
    "Answers in a thread of a GitLab merge request, and resolves or reopens the thread.",
  id: "gitlab::mr::reply",
  input: Schema.Struct({
    ...mr,
    body: optional(
      Schema.NonEmptyString,
      "The answer, Markdown, without /commands."
    ),
    discussion_id: Schema.String.check(
      Schema.isPattern(/^[0-9a-f]+$/u)
    ).annotate({
      description: "The thread's id, from gitlab::mr::discussions.",
    }),
    resolve: optional(
      Schema.Boolean,
      "true resolves the thread, false reopens it."
    ),
    thread_author: Username.annotate({
      description:
        "The username of who wrote the thread's first comment. The person reads it when approving, and nothing is sent when it is another.",
    }),
    thread_starts_with: Schema.NonEmptyString.annotate({
      description:
        "The first 200 characters of the thread's first comment, all of it when shorter. The person reads it when approving, and nothing is sent when it is another.",
    }),
  }),
  line: ({
    account: as,
    body,
    discussion_id,
    resolve,
    thread_author,
    thread_starts_with,
    ...which
  }) => {
    const follows = [
      ...(resolve === true ? [MERGES, MAY_RUN] : []),
      told(who("followers"), body),
    ];
    return fitted(
      (most, say) =>
        `${answering(body, resolve, most)} the thread @${thread_author} began ${quoted(thread_starts_with, most, quotedText)} (${discussion_id.slice(0, 8)}…) on ${mrOf(which, most, say)}${ending(say, ...follows)}`,
      as
    );
  },
  output: Discussion,
  wrong: ({ body, resolve }) =>
    body === undefined && resolve === undefined
      ? "give body, resolve or both"
      : quickActionIn(body),
});
