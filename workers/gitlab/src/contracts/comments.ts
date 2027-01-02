// The account's own comments on a merge request or an issue, changed or taken away. A changed text can be
// changed back, so it is two functions (split); a deleted comment nobody gives back, so that one asks.
import { Schema } from "effect";
import { quotedText } from "person-approval/line";

import { FREES_MERGE, GONE } from "../api-table.ts";
import { ending, tells } from "../said.ts";
import { fitted, quoted } from "../words.ts";
import type { Say } from "../words.ts";
import { asking, AskFailure, noCommandIn, split } from "./asking.ts";
import { issueOf } from "./issue-changes.ts";
import { mrOf } from "./mr-changes.ts";
import { answered, NotDone } from "./not-done.ts";
import {
  account,
  Iid,
  NamedProject,
  nameNow,
  Note,
  NumericId,
  optional,
} from "./shapes.ts";

const comment = {
  account,
  comment_id: NumericId.annotate({
    description:
      "The comment's number: id of a note of gitlab::mr::discussions or gitlab::issue::notes.",
  }),
  iid: Iid,
  kind: Schema.Literals(["issue", "merge_request"]).annotate({
    description: "What it is a comment on: iid is the number of that.",
  }),
  project: NamedProject,
  title_now: nameNow("title of that issue or merge request"),
  was: Schema.NonEmptyString.annotate({
    description:
      "The comment as it was read, all of it. The person reads how it begins when approving, and nothing changes when it says something else by now.",
  }),
};
const Comment = Schema.Struct(comment);
type Which = Omit<typeof Comment.Type, "account">;

/** Which comment a call is about, as the person reads it. */
const commentOf = (
  { comment_id, kind, was, ...item }: Which,
  most: number,
  say: Say
) =>
  `comment ${quoted(was, most, quotedText)} (${comment_id}) on ${(kind === "issue" ? issueOf : mrOf)(item, most, say)}`;

export const {
  contract: editCommentAny,
  describe: describeEditCommentAny,
  own: editComment,
} = split({
  title: "Edit a comment",
  when: "the person opened the issue, when it is a comment on one, and the new text names nobody (any @ counts, any character written as its number or name, and any % with two characters, as in a link's %20)",
  description:
    "Changes the text of a comment the account wrote on a GitLab merge request or issue, on a line of the diff too.",
  fails: NotDone,
  id: "gitlab::comment::edit",
  input: Schema.Struct({
    ...comment,
    body: Schema.NonEmptyString.annotate({
      description: "The new text, all of it, Markdown, without /commands.",
    }),
  }),
  line: ({ account: as, body, ...which }) =>
    fitted(
      (most, say) =>
        `Change the ${commentOf(which, most, say)} to ${quoted(body, most, quotedText)}${ending(say, tells(body))}`,
      as
    ),
  output: Schema.Struct({ ...answered, comment: Note }),
  wrong: noCommandIn(({ body }) => body),
});

export const { contract: deleteComment, describe: describeDeleteComment } =
  asking({
    title: "Delete a comment",
    description:
      "Deletes a comment the account wrote on a GitLab merge request or issue, for good. Answers to it stay.",
    error: Schema.Union([AskFailure, NotDone]),
    id: "gitlab::comment::delete",
    input: Comment,
    line: ({ account: as, ...which }) =>
      fitted(
        (most, say) =>
          `Delete the ${commentOf(which, most, say)}${ending(say, which.kind === "issue" ? GONE : FREES_MERGE)}`,
        as
      ),
    output: Schema.Struct({
      ...answered,
      before: optional(Note, "The comment as it was."),
    }),
  });
